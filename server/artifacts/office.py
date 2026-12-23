"""从同一份需求评估快照生成 Office 文档，回读通过后才输出文件。"""
import io
import json
import sys
from itertools import zip_longest


LABELS = {
    "index": "序号", "title": "需求标题", "description": "业务描述", "scope": "范围",
    "acceptanceCriteria": "验收条件", "estimates": "投入依据", "missingInformation": "待确认",
    "owner": "负责人", "department": "负责部门", "capability": "已有能力", "feasibility": "能否承接",
    "people": "人员投入", "hours": "预计工时", "cost": "预计成本", "estimateBasis": "人工估算依据",
}
ESTIMATES = ("people", "hours", "cost", "estimateBasis")
DEFAULT_COLUMNS = ("index", "title", "description", "scope", "acceptanceCriteria", "estimates", "missingInformation")
BLUE = "214D83"


def text(value):
    return "" if value is None else str(value).replace("\r\n", "\n").replace("\r", "\n")


def entries(data, options):
    for index, item in enumerate(data["requirements"], 1):
        fields = {key: text(item.get(key)) for key in LABELS}
        fields["index"] = index
        fields["owner"] = fields["owner"].strip() or "待确认"
        fields["department"] = fields["department"].strip() or "待确认"
        fields["estimates"] = "\n".join(LABELS[key] + "　" + fields[key] for key in ESTIMATES if fields[key])
        references = []
        for ref in item.get("evidence") or []:
            linked = ref.get("fields") or []
            if not options.get("includeEstimates", True) and linked:
                linked = [key for key in linked if key not in ESTIMATES]
                if not linked:
                    continue
            references.append(("、".join(LABELS[key] for key in linked if key in LABELS),
                               text(ref.get("sourceName") or ref.get("title")), text(ref.get("locator")), text(ref.get("quote"))))
        yield fields, references


def narrative_keys(options):
    keys = ["description", "scope", "acceptanceCriteria", "capability", "feasibility"]
    if options.get("template") == "brief":
        keys = ["feasibility", "scope", "acceptanceCriteria"]
    keys.extend(key for key in ("owner", "department") if options.get(key))
    if options.get("includeEstimates", True):
        keys.extend(ESTIMATES)
    if not options.get("separateQuestions"):
        keys.append("missingInformation")
    return keys


def sections(data, items, options):
    # 固定版式和演示文稿使用与 Word 相同的字段、引用过滤和待确认分组。
    result = [{"heading": data["title"], "lines": [data.get("summary") or f"共 {len(items)} 项需求"]}]
    keys = narrative_keys(options)
    for item, references in items:
        lines = [LABELS[k] + "　" + item[k] for k in keys if item[k]]
        if options.get("includeEvidence", True):
            for fields, source, location, quote in references:
                lines.append(" · ".join(p for p in ("出处", source, location, fields) if p))
                if quote:
                    lines.append(quote)
        result.append({"heading": f'{item["index"]}. {item["title"]}', "lines": lines})
    if options.get("separateQuestions"):
        lines = [f'{i["index"]}. {i["title"]}　{i["missingInformation"]}' for i, _ in items if i["missingInformation"]]
        result.append({"heading": "待确认事项", "lines": lines or ["本次评估未列待确认事项。"]})
    return result


def word(data, items, options):
    from docx import Document
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    from docx.shared import Cm, Pt, RGBColor

    doc = Document()
    doc.core_properties.title = data["title"]
    doc.core_properties.author = "研枢"
    doc.core_properties.comments = ""
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21), Cm(29.7)
    section.left_margin = section.right_margin = Cm(2.3)
    section.top_margin = section.bottom_margin = Cm(2.2)
    for style, size, color in (("Normal", 11, "273649"), ("Title", 22, BLUE), ("Subtitle", 12, "53677E"),
                               ("Heading 1", 16, BLUE), ("Heading 2", 13, "17665D")):
        block = doc.styles[style]
        block.font.name = "Arial"
        block.element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
        block.font.size, block.font.color.rgb = Pt(size), RGBColor.from_string(color)
    body = doc.styles["Normal"].paragraph_format
    body.line_spacing = 1.35
    body.space_after = Pt(5)
    page = OxmlElement("w:fldSimple")
    page.set(qn("w:instr"), "PAGE")
    footer = section.footer.paragraphs[0]
    footer.alignment = 2
    footer._p.append(page)
    doc.add_heading(data["title"], level=0)
    if options.get("subtitle"):
        doc.add_paragraph(text(options["subtitle"]), "Subtitle")
    if data.get("summary"):
        doc.add_heading("分析摘要", level=1)
        doc.add_paragraph(text(data["summary"]))
    doc.add_heading("需求清单", level=1)
    keys = narrative_keys(options)
    for item, references in items:
        doc.add_heading(f'{item["index"]}. {item["title"]}', level=2)
        for key in keys:
            if item[key]:
                line = doc.add_paragraph()
                line.add_run(LABELS[key] + "　").bold = True
                line.add_run(item[key])
        if options.get("includeEvidence", True) and references:
            for fields, source, location, quote in references:
                label = " · ".join(part for part in ("出处", source, location, fields) if part)
                line = doc.add_paragraph()
                line.paragraph_format.left_indent = Cm(0.5)
                run = line.add_run(label)
                run.font.color.rgb = RGBColor.from_string(BLUE)
                run.font.size = Pt(10)
                if quote:
                    line.add_run("\n" + quote).font.size = Pt(10)
    if options.get("separateQuestions"):
        doc.add_heading("待确认事项", level=1)
        questions = [item for item, _ in items if item["missingInformation"]]
        if not questions:
            doc.add_paragraph("本次评估未列待确认事项。")
        for item in questions:
            doc.add_heading(f'{item["index"]}. {item["title"]}', level=2)
            doc.add_paragraph(item["missingInformation"])

    output = io.BytesIO()
    doc.save(output)
    if [p.text for p in Document(output).paragraphs] != [p.text for p in doc.paragraphs]:
        raise ValueError("Word 正文校验失败")
    return output.getvalue()


def cell_parts(value):
    # openpyxl 会截去第 32767 字符之后的内容。超长值续行，兼顾占两个 UTF-16 单元的字符。
    if not isinstance(value, str) or len(value.encode("utf-16-le")) <= 65534:
        return [None if value == "" else value]
    return [value[i:i + 16000] for i in range(0, len(value), 16000)]


def excel(data, items, options):
    from openpyxl import Workbook, load_workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    book = Workbook()
    book.remove(book.active)
    book.properties.creator = "研枢"
    expected = {}
    body_font = Font(name="Microsoft YaHei", size=10, color="273649")
    header_font = Font(name="Microsoft YaHei", size=10, bold=True, color="FFFFFF")
    fills = [PatternFill("solid", fgColor=shade) for shade in (BLUE, "F0F5FA", "FFFFFF")]
    body_alignment = Alignment(wrap_text=True, vertical="top")
    header_alignment = Alignment(wrap_text=True, vertical="center")

    def table(name, headings, widths, rows):
        sheet = book.create_sheet(name)
        sheet.freeze_panes = "A2"
        sheet.sheet_view.showGridLines = False
        sheet.print_title_rows = "1:1"
        sheet.sheet_properties.pageSetUpPr.fitToPage = True
        sheet.page_setup.orientation = "landscape"
        sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
        sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
        sheet.page_margins.left = sheet.page_margins.right = 0.35
        for i, width in enumerate(widths, 1):
            sheet.column_dimensions[get_column_letter(i)].width = width
        values = [tuple(headings)]
        for row in rows:
            values.extend(zip_longest(*(cell_parts(value) for value in row)))
        expected[name] = values
        for index, row in enumerate(values, 1):
            fill = fills[0 if index == 1 else 1 + index % 2]
            for column, value in enumerate(row, 1):
                cell = sheet.cell(index, column, value)
                if isinstance(value, str):
                    # 原文可能以等号开头或恰好是 Excel 错误码，按文本写入，不改变可见内容。
                    cell.data_type = "s"
                cell.alignment = header_alignment if index == 1 else body_alignment
                cell.font = header_font if index == 1 else body_font
                cell.fill = fill
        sheet.row_dimensions[1].height = 26
        sheet.auto_filter.ref = sheet.dimensions

    aliases = {label: key for key, label in LABELS.items()}
    default = ("index", "title", "feasibility", "scope", "acceptanceCriteria", "estimates", "missingInformation") \
        if options.get("template") == "brief" else DEFAULT_COLUMNS
    columns = [aliases.get(key, key) for key in options.get("columns") or default]
    columns.extend(key for key in ("owner", "department") if options.get(key) and key not in columns)
    if not options.get("includeEstimates", True):
        columns = [key for key in columns if key not in (*ESTIMATES, "estimates")]
    if options.get("separateQuestions"):
        columns = [key for key in columns if key != "missingInformation"]
    if not columns or len(columns) != len(set(columns)):
        raise ValueError("请核对所选列")
    widths = {"index": 9, "title": 22, "owner": 16, "department": 18, "acceptanceCriteria": 32, "estimates": 30}
    table("需求清单", [LABELS[key] for key in columns], [widths.get(key, 25) for key in columns],
          ([item[key] for key in columns] for item, _ in items))
    if options.get("separateQuestions"):
        table("待确认事项", ["序号", "需求标题", "待确认"], [9, 32, 68],
              ((item["index"], item["title"], item["missingInformation"]) for item, _ in items if item["missingInformation"]))
    if options.get("includeEvidence", True) and any(refs for _, refs in items):
        table("出处", ["序号", "需求标题", "对应内容", "来源", "位置", "原文"], [9, 28, 23, 28, 25, 65],
              ((item["index"], item["title"], *ref) for item, refs in items for ref in refs))
    overview = [("标题", data["title"])]
    if options.get("subtitle"):
        overview.append(("副标题", text(options["subtitle"])))
    if data.get("summary"):
        overview.append(("分析摘要", text(data["summary"])))
    for item, _ in items:
        assessment = "\n".join(LABELS[key] + "　" + item[key] for key in ("capability", "feasibility") if item[key])
        if assessment:
            overview.append((f'{item["index"]}. {item["title"]}', assessment))
    table("分析概览", ["项目", "内容"], [33, 80], overview)

    output = io.BytesIO()
    book.save(output)
    check = load_workbook(output, read_only=True)
    try:
        for name, rows in expected.items():
            if list(check[name].values) != rows:
                raise ValueError("Excel 内容校验失败")
    finally:
        check.close()
    return output.getvalue()


if __name__ == "__main__":
    request = json.load(sys.stdin)
    settings = request["options"]
    items = list(entries(request, settings))
    if request["format"] in ("pdf", "pptx"):
        json.dump(sections(request, items, settings), sys.stdout, ensure_ascii=False)
    else:
        renderer = {"docx": word, "xlsx": excel}[request["format"]]
        sys.stdout.buffer.write(renderer(request, items, settings))
