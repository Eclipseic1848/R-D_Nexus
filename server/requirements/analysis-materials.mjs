import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { MAX_BUSINESS_SPREADSHEET_BYTES } from '../../shared/imports/business-import.mjs';
import { lineLocation } from './evidence-location.ts';

export const MAX_ANALYSIS_MATERIAL_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_LENGTH = 40_000;
const MAX_EXCERPTS = 100;
const MAX_PASSAGE_LENGTH = 2_000;
const limits = detailed => detailed ? { characters: 160_000, passages: 1000 }
  : { characters: MAX_TEXT_LENGTH, passages: MAX_EXCERPTS };
const TEXT_TYPES = new Set(['.txt', '.md', '.csv']);
const OFFICE_TYPES = new Set(['.docx', '.xlsx', '.pptx', '.pdf']);

export function supportsMaterialText(name) {
  const type = extname(name).toLowerCase();
  return TEXT_TYPES.has(type) || OFFICE_TYPES.has(type);
}

function readText(bytes) {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : null;
  if (utf16) return new TextDecoder(utf16, { fatal: true }).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
  }
}

function* textPassages(text, preciseLines) {
  let start = 1;
  let end = 1;
  let passage = '';
  function excerpt() {
    const value = passage.trim();
    if (!preciseLines || !value) return { location: lineLocation(start, end), text: value };
    // 摘录去掉首尾空白后，区间也只保留正文实际覆盖的行。
    const first = start + passage.slice(0, passage.indexOf(value)).split('\n').length - 1;
    return { location: lineLocation(first, first + value.split('\n').length - 1), text: value };
  }
  for (const [index, rawLine] of text.split(/\r\n?|\n/u).entries()) {
    const line = index + 1;
    for (const part of rawLine.match(/[\s\S]{1,1800}/gu) || ['']) {
      if (passage && (line - start >= 12 || passage.length + part.length + 1 > MAX_PASSAGE_LENGTH)) {
        yield excerpt();
        passage = '';
      }
      if (!passage) start = line;
      // 同一长行拆出的连续片段之间没有物理换行。
      passage += (passage && (!preciseLines || line !== end) ? '\n' : '') + part;
      end = line;
    }
  }
  if (passage.trim()) yield excerpt();
}

function collectPassages(passages, detailed) {
  const maximum = limits(detailed);
  const excerpts = [];
  let used = 0;
  for (const passage of passages) {
    if (!passage.text) continue;
    if (excerpts.length >= maximum.passages || used + passage.text.length > maximum.characters) {
      return { excerpts, truncated: true };
    }
    excerpts.push(passage);
    used += passage.text.length;
  }
  return { excerpts, truncated: false };
}

// 办公解析复用本机 Python 库。文件只经标准输入传递，解析进程不继承模型凭据。
const OFFICE_READER = String.raw`
import io
import base64
import json
import sys
import warnings
import zipfile

file_type, max_chars, max_excerpts, max_passage, detailed = sys.argv[1:]
pages, images = [], {}
image_bytes = 0
max_chars, max_excerpts, max_passage = map(int, (max_chars, max_excerpts, max_passage))
data = sys.stdin.buffer.read()
warnings.filterwarnings("ignore")

class MaterialError(Exception):
    pass

def validate_archive():
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if (len(entries) > 2000 or sum(item.file_size for item in entries) > 48 * 1024**2
                or any(item.file_size > 16 * 1024**2 for item in entries)):
            raise MaterialError("办公文档展开后体积过大，请拆成较小的文档。")

def read_pdf():
    from pypdf import PdfReader, overwrite_configuration
    overwrite_configuration(zlib_maximum_output_length=16 * 1024**2)
    file = PdfReader(io.BytesIO(data))
    if file.is_encrypted:
        raise MaterialError("PDF 已加密，请上传已解除密码的副本。")
    for number, page in enumerate(file.pages, 1):
        if number > (480 if detailed else 120):
            return True
        yield f"第 {number} 页", page.extract_text() or ""
    return False

def read_word():
    from docx import Document
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    validate_archive()
    document = Document(io.BytesIO(data))
    paragraph = 0
    table = 0
    for block in document.iter_inner_content():
        if isinstance(block, Paragraph):
            paragraph += 1
            yield f"第 {paragraph} 段", block.text
        elif isinstance(block, Table):
            table += 1
            for number, row in enumerate(block.rows, 1):
                yield f"表格 {table} 第 {number} 行", " ｜ ".join(cell.text for cell in row.cells)

def read_slides():
    from docx.opc.constants import CONTENT_TYPE, RELATIONSHIP_TYPE
    from docx.opc.package import OpcPackage
    from lxml import etree
    validate_archive()
    presentation = OpcPackage.open(io.BytesIO(data)).main_document_part
    if presentation.content_type != CONTENT_TYPE.PML_PRESENTATION_MAIN:
        raise ValueError()
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    ns = {"p": "http://schemas.openxmlformats.org/presentationml/2006/main",
          "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}

    def text_frame(body):
        if body is None:
            return ""
        # 段落之间用换行，段内保留软换行，样式不同的连续文字仍属于同一段。
        def paragraph_text(paragraph):
            for run in paragraph:
                if run.tag == "{%s}br" % ns["a"]:
                    yield "\v"
                elif run.tag in ("{%s}r" % ns["a"], "{%s}fld" % ns["a"]):
                    yield run.findtext("a:t", "", ns)
        return "\n".join("".join(paragraph_text(p)) for p in body.findall("a:p", ns))

    def shape_text(shapes):
        for shape in shapes:
            if shape.tag == "{%s}grpSp" % ns["p"]:
                yield from shape_text(shape)
            elif shape.tag == "{%s}sp" % ns["p"]:
                yield text_frame(shape.find("p:txBody", ns))
            elif shape.tag == "{%s}graphicFrame" % ns["p"]:
                for row in shape.findall("a:graphic/a:graphicData/a:tbl/a:tr", ns):
                    yield " ｜ ".join(text_frame(cell.find("a:txBody", ns)) for cell in row.findall("a:tc", ns))

    # 只读取可见页的内嵌图片，按部件去重。外链、隐藏页和备注不参与识别。
    def picture(part, node):
        global image_bytes
        from docx.image.image import Image
        blip = node.find("p:blipFill/a:blip", ns)
        if blip is None:
            return None
        relation = part.rels.get(blip.get("{%s}embed" % ns["r"]))
        if not relation or relation.is_external or relation.reltype != RELATIONSHIP_TYPE.IMAGE:
            return None
        target = relation.target_part
        key = str(target.partname)
        if key in images:
            return key
        if target.content_type not in {"image/png", "image/jpeg"} or len(images) >= 32:
            return None
        blob = target.blob
        if image_bytes + len(blob) > 6 * 1024**2:
            return None
        try:
            img = Image.from_blob(blob)
            if img.px_width * img.px_height > 10000000 or min(img.px_width, img.px_height) < 16:
                return None
        except Exception:
            return None
        image_bytes += len(blob)
        images[key] = base64.b64encode(blob).decode("ascii")
        return key

    # 以文稿中的关系顺序定位原始页码。
    root = etree.fromstring(presentation.blob, parser)
    for number, ref in enumerate(root.findall("p:sldIdLst/p:sldId", ns), 1):
        rel = presentation.rels[ref.attrib["{%s}id" % ns["r"]]]
        if rel.is_external or rel.reltype != RELATIONSHIP_TYPE.SLIDE:
            raise ValueError()
        slide = etree.fromstring(rel.target_part.blob, parser)
        if slide.get("show") in {"0", "false", "off"}:
            if detailed:
                pages.append({"number": number, "hidden": True})
            continue
        shapes = slide.find("p:cSld/p:spTree", ns)
        text = "\n".join(shape_text(shapes))
        if detailed:
            pages.append({"number": number, "hasText": bool(text.strip()),
                          "pictures": [picture(rel.target_part, node) for node in shapes.iterfind(".//p:pic", ns)]})
        yield f"第 {number} 张幻灯片", text

def open_excel():
    from openpyxl import load_workbook
    validate_archive()
    return load_workbook(io.BytesIO(data), read_only=True, data_only=True, keep_links=False)

def read_excel():
    from openpyxl.utils import get_column_letter
    workbook = open_excel()
    truncated = False
    try:
        for sheet in workbook.worksheets:
            if sheet.sheet_state != "visible":
                continue
            if (sheet.max_column or 0) > 120:
                truncated = True
            sheet.reset_dimensions()
            for number, row in enumerate(sheet.iter_rows(max_row=8001, max_col=120, values_only=True), 1):
                if number > 8000:
                    truncated = True
                    break
                cells = (f"{get_column_letter(col)}: {value}" for col, value in enumerate(row, 1)
                         if value is not None and str(value).strip())
                yield f"工作表「{sheet.title}」第 {number} 行", " ｜ ".join(cells)
    finally:
        workbook.close()
    return truncated

def read_roster():
    header = ("用户名", "工号", "中心名称", "部门名称", "职位")
    workbook = open_excel()
    records = []
    matched = False

    def text(value):
        return str(value).strip() if value is not None else ""

    try:
        for sheet in workbook.worksheets:
            if sheet.sheet_state != "visible":
                continue
            sheet.reset_dimensions()
            rows = sheet.iter_rows(max_col=120)
            next(rows, ())
            next(rows, ())
            headings = [text(cell.value) for cell in next(rows, ())]
            if not all(label in headings for label in header):
                continue
            if any(headings.count(label) != 1 for label in header):
                raise MaterialError("人员名册第 3 行包含重复的列名，请核对表头。")
            matched = True
            indexes = [headings.index(label) for label in header]
            for number, row in enumerate(rows, 4):
                if number > 8000:
                    raise MaterialError("人员名册工作表超过 8000 行，请拆分文件后重新预览。")
                cells = [text(row[index].value) for index in indexes]
                if not any(cells[index] for index in (0, 1, 3, 4)):
                    continue
                code = row[indexes[1]]
                if type(code.value) in (int, float) and int(code.value) == code.value:
                    numeric = str(int(code.value))
                    fmt = code.number_format
                    cells[1] = numeric.zfill(len(fmt)) if fmt and set(fmt) == {"0"} else numeric
                records.append({"sheet": sheet.title, "row": number, "cells": cells})
                if len(records) > 1000:
                    raise MaterialError("一次最多预览 1000 条人员名册，请拆分文件。")
    finally:
        workbook.close()
    if not matched:
        raise MaterialError("请在工作表第 3 行填写用户名、工号、中心名称、部门名称、职位。")
    if not records:
        raise MaterialError("名册没有人员数据，请从第 4 行填写。")
    return {"rows": records}


def read_import():
    def cell_text(value):
        return str(value).strip() if value is not None else ""
    workbook = open_excel()
    try:
        for sheet in workbook.worksheets:
            if sheet.sheet_state != "visible":
                continue
            sheet.reset_dimensions()
            rows = enumerate(sheet.iter_rows(max_row=8001, max_col=80, values_only=True), 1)
            headings = []
            for _, row in rows:
                headings = [cell_text(value) for value in row]
                if any(headings):
                    break
            if not any(headings):
                continue
            filled = [heading for heading in headings if heading]
            if len(filled) != len(set(filled)):
                raise MaterialError("Excel 表头有重复列名，请核对后重试。")
            data = []
            for number, row in rows:
                if number > 8000:
                    raise MaterialError("Excel 超过 8000 行，请拆分文件后重新导入。")
                cells = [cell_text(value) for value in row]
                if not any(cells):
                    continue
                data.append({"row": number, "cells": cells})
                if len(data) > 10000:
                    raise MaterialError("单次最多导入 10000 行，请拆分文件。")
            return {"headings": headings, "rows": data}
        raise MaterialError("Excel 没有可见工作表和表头。")
    finally:
        workbook.close()

def create_import_template():
    from openpyxl import Workbook
    from openpyxl.styles import Font
    from openpyxl.utils import get_column_letter
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "业务导入"
    sheet.append(json.loads(data))
    sheet.freeze_panes = "D2"
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        sheet.column_dimensions[get_column_letter(cell.column)].width = 24
        if cell.column == 1:
            sheet.column_dimensions[cell.column_letter].number_format = "@"
    output = io.BytesIO()
    workbook.save(output)
    return {"content": base64.b64encode(output.getvalue()).decode("ascii")}

def collect(source):
    excerpts = []
    used = 0
    while True:
        try:
            location, text = next(source)
        except StopIteration as finished:
            return {"excerpts": excerpts, "truncated": bool(finished.value)}
        text = text.replace("\x00", "").strip()
        for offset in range(0, len(text), max_passage):
            passage = text[offset:offset+max_passage].strip()
            if excerpts and (len(excerpts) >= max_excerpts or used + len(passage) > max_chars):
                return {"excerpts": excerpts, "truncated": True}
            if passage:
                excerpts.append({"location": location, "text": passage})
                used += len(passage)

try:
    if file_type == "roster":
        result = read_roster()
    elif file_type == "import":
        result = read_import()
    elif file_type == "import-template":
        result = create_import_template()
    else:
        source = {".pdf": read_pdf, ".docx": read_word, ".xlsx": read_excel, ".pptx": read_slides}[file_type]
        result = collect(source())
        if pages:
            result.update(pages=pages, images=images)
except MaterialError as error:
    result = {"error": str(error)}
except ImportError:
    result = {"error": "暂时无法读取这种文档，请导出为文本后重试。"}
except Exception:
    result = {"error": "文档内容无法读取，请检查文件能否正常打开。"}
print(json.dumps(result, ensure_ascii=False))
`;

function readOffice(type, bytes, detailed = false) {
  const allowed = new Set(['path', 'systemroot', 'windir', 'appdata', 'userprofile', 'homedrive', 'homepath', 'home']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.has(name.toLowerCase())));
  return new Promise((resolve, reject) => {
    const child = execFile('python', [
      '-E', '-P', '-X', 'utf8', '-c', OFFICE_READER,
      type, String(limits(detailed).characters), String(limits(detailed).passages), String(MAX_PASSAGE_LENGTH), detailed ? '1' : '',
    ], { timeout: 12000, maxBuffer: (detailed ? 12 : 4) * 1024 * 1024, env, windowsHide: true, encoding: 'utf8' }, (error, output) => {
      if (error) {
        reject(new Error(error.code === 'ENOENT'
          ? '暂时无法读取办公文档，请导出为文本后重试。'
          : '读取资料用时过长或文件无法打开，请拆分后重试。'));
        return;
      }
      try {
        const result = JSON.parse(output);
        if (result.error) reject(new Error(result.error));
        else resolve(result);
      } catch {
        reject(new Error('文档内容无法读取，请检查文件能否正常打开。'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(bytes);
  });
}

async function recognizePictures(images) {
  const directory = await mkdtemp(join(tmpdir(), 'nexus-ocr-'));
  try {
    // 识别器要求多语种字库位于同一目录。只复制本机随包字库，图片始终走标准输入。
    for (const { default: language } of await Promise.all([import('@tesseract.js-data/chi_sim'), import('@tesseract.js-data/eng')])) {
      const file = language.code + '.traineddata.gz';
      await copyFile(join(language.langPath, '..', '4.0.0_best_int', file), join(directory, file));
    }
    const reader = fileURLToPath(new URL('./slide-ocr.mjs', import.meta.url));
    return await new Promise(resolve => {
      const child = execFile(process.execPath, [reader, directory], {
        env: { SystemRoot: process.env.SystemRoot }, windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024,
      }, (_error, stdout) => resolve(stdout));
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(images));
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function readPictures(result) {
  const { images } = result;
  delete result.images;
  const recognized = new Map();
  if (Object.keys(images).length) {
    const output = await recognizePictures(images);
    // 超时也保留已完整返回的页图，未完成部分明确列出。
    for (const line of output.split('\n')) {
      if (!line) continue;
      try {
        const { key, text } = JSON.parse(line);
        if (text) recognized.set(key, text);
      } catch { /* 忽略未传输完整的最后一条。 */ }
    }
  }
  const visible = result.pages.filter(page => !page.hidden);
  let total = 0, read = 0;
  const pending = [];
  const passages = [];
  for (const page of visible) {
    const { pictures } = page;
    page.pictures = pictures.length;
    page.recognized = 0;
    total += pictures.length;
    for (const [i, key] of pictures.entries()) {
      const text = recognized.get(key);
      if (!text) continue;
      read++;
      page.recognized++;
      passages.push({ location: '第 ' + page.number + ' 张幻灯片 · 图片 ' + (i + 1) + '（文字识别）', text });
    }
    if (pictures.length > page.recognized || (!page.hasText && !page.recognized)) pending.push(page.number);
  }
  const combined = collectPassages([...result.excerpts, ...passages], true);
  result.excerpts = combined.excerpts;
  result.truncated ||= combined.truncated;
  result.coverage = '可见 ' + visible.length + ' 页，跳过隐藏页 ' + (result.pages.length - visible.length)
    + ' 页，' + total + ' 张图片中 ' + read + ' 张识别出文字'
    + (pending.length ? '。第 ' + pending.join('、') + ' 页有空白或未识别的内容，请对照原件核实' : '');
}

function materialBytes(content, maxBytes = MAX_ANALYSIS_MATERIAL_BYTES) {
  const sizeMessage = `单份资料最多 ${maxBytes / (1024 * 1024)} MB。`;
  if (typeof content === 'string' && content.length > 4 * Math.ceil(maxBytes / 3)) {
    throw new Error(sizeMessage);
  }
  if (!Buffer.isBuffer(content)
      && (typeof content !== 'string' || content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(content))) {
    throw new Error('资料内容格式有误，请重新上传。');
  }
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'base64');
  if (bytes.length > maxBytes) throw new Error(sizeMessage);
  if (!bytes.length) throw new Error('资料是空文件，请重新选择。');
  return bytes;
}

export async function parseRosterSpreadsheet({ name, content } = {}) {
  if (typeof name !== 'string' || name.length > 255 || extname(name).toLowerCase() !== '.xlsx')
    throw new Error('请选择 Excel（.xlsx）人员名册。');
  return readOffice('roster', materialBytes(content));
}

export async function parseBusinessSpreadsheet({ name, content } = {}) {
  if (typeof name !== 'string' || name.length > 255 || extname(name).toLowerCase() !== '.xlsx')
    throw new Error('请选择 Excel（.xlsx）业务导入文件。');
  return readOffice('import', materialBytes(content, MAX_BUSINESS_SPREADSHEET_BYTES));
}

export function businessSpreadsheetTemplate(headings) {
  return readOffice('import-template', JSON.stringify(headings));
}

export async function parseAnalysisMaterial({ name, content } = {}, { preciseLines = false, detailed = false } = {}) {
  if (typeof name !== 'string' || !name.trim() || name.length > 255) throw new Error('请使用有效的资料文件名。');
  const type = extname(name).toLowerCase();
  if (!supportsMaterialText(name)) {
    throw new Error('请选择 PDF、Word（.docx）、Excel（.xlsx）、PowerPoint（.pptx）、TXT、Markdown 或 CSV 文档。');
  }
  const bytes = materialBytes(content);
  let result;
  if (OFFICE_TYPES.has(type)) {
    result = await readOffice(type, bytes, detailed);
    if (result.pages) await readPictures(result);
  } else {
    let text;
    try {
      text = readText(bytes);
      if (text.includes('\0')) throw new Error('二进制文件');
    } catch {
      throw new Error('文本编码无法识别，请另存为 UTF-8 后重试。');
    }
    result = collectPassages(textPassages(text, preciseLines), detailed);
  }
  if (detailed && result.truncated) throw new Error('这份资料只读到部分内容，请按章节或工作表拆分上传后再分析。');
  if (!result.excerpts.length) {
    if (result.pages) throw new Error('幻灯片没有可辨认的文字，请上传清晰图片或补充对应页的原文。');
    throw new Error(type === '.pdf'
      ? 'PDF 没有可复制的文字，请上传文字版或粘贴相关内容。'
      : '资料里没有可读取的内容。');
  }
  return { name, ...result };
}
