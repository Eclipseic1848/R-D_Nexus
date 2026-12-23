"""只回读本平台生成并已通过访问校验的成果，不解析用户上传的资料。"""
import io
import json
import re
import sys
import zipfile
from xml.etree import ElementTree


def read_pages(stream, kind):
    if kind == "pdf":
        from pypdf import PdfReader
        return [{"lines": p.extract_text().splitlines()} for p in PdfReader(stream, strict=True).pages]
    if kind == "pptx":
        with zipfile.ZipFile(stream) as slides:
            parts = [x for x in slides.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", x)]
            pages = []
            for i in range(1, len(parts) + 1):
                slide = ElementTree.fromstring(slides.read(f"ppt/slides/slide{i}.xml"))
                pages.append({"lines": [t.text for t in slide.iter("{http://schemas.openxmlformats.org/drawingml/2006/main}t") if t.text]})
            return pages
    if kind == "xlsx":
        from openpyxl import load_workbook
        book = load_workbook(stream, read_only=True)
        try:
            return [{"title": s.title, "rows": list(s.values)} for s in book]
        finally:
            book.close()
    if kind == "docx":
        from docx import Document
        # Word 按实际章节导航，不将浏览器换行当作打印页码。
        pages = []
        for p in Document(stream).paragraphs:
            if not pages or (p.style.name == "Heading 1" and pages[-1]["lines"]):
                pages.append({"title": p.text, "lines": []})
            else:
                pages[-1]["lines"].append(p.text)
        return pages
    raise ValueError("未知成果格式")


if __name__ == "__main__":
    result = read_pages(io.BytesIO(sys.stdin.buffer.read()), sys.argv[1])
    if not result:
        raise ValueError("没有可展示的成果内容")
    json.dump({"pages": result}, sys.stdout, ensure_ascii=False)
