"""Build report/实验报告.docx from report/实验报告.md.

Requires python-docx. Example:
  python scripts/build_report.py --repo https://github.com/user/repo --pages https://user.github.io/repo/
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_ALIGN_VERTICAL, WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Inches, Pt, RGBColor


ROOT = Path(__file__).resolve().parents[1]
REPORT_MD = ROOT / "report" / "实验报告.md"
REPORT_DOCX = ROOT / "report" / "实验报告.docx"

BODY_FONT = "Times New Roman"
BODY_EAST_ASIA = "宋体"
HEADING_FONT = "Times New Roman"
HEADING_EAST_ASIA = "黑体"
MONO_FONT = "Consolas"
BLACK = RGBColor(0, 0, 0)
MUTED = RGBColor(89, 89, 89)
HYPERLINK = RGBColor(5, 99, 193)


def set_run_font(
    run,
    *,
    size: float = 12,
    bold: bool = False,
    italic: bool = False,
    color: RGBColor | None = None,
    name: str = BODY_FONT,
    east_asia: str = BODY_EAST_ASIA,
    mono: bool = False,
):
    run.font.name = MONO_FONT if mono else name
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.italic = italic
    if color is not None:
        run.font.color.rgb = color
    r_pr = run._element.get_or_add_rPr()
    r_fonts = r_pr.find(qn("w:rFonts"))
    if r_fonts is None:
        r_fonts = OxmlElement("w:rFonts")
        r_pr.insert(0, r_fonts)
    r_fonts.set(qn("w:ascii"), MONO_FONT if mono else name)
    r_fonts.set(qn("w:hAnsi"), MONO_FONT if mono else name)
    r_fonts.set(qn("w:eastAsia"), east_asia)
    r_fonts.set(qn("w:cs"), MONO_FONT if mono else name)
    return run


def shade_run(run, fill: str):
    r_pr = run._element.get_or_add_rPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    r_pr.append(shd)


def set_cell_shading(cell, fill: str):
    tc_pr = cell._tc.get_or_add_tcPr()
    for existing in tc_pr.findall(qn("w:shd")):
        tc_pr.remove(existing)
    shd = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{fill}"/>')
    tc_pr.append(shd)


def set_cell_margins(cell, top: int = 80, start: int = 100, bottom: int = 80, end: int = 100):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for margin_name, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{margin_name}"))
        if node is None:
            node = OxmlElement(f"w:{margin_name}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def set_table_borders(table, color: str = "000000", size: str = "4"):
    tbl_pr = table._tbl.tblPr
    borders = tbl_pr.first_child_found_in("w:tblBorders")
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        tbl_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = borders.find(qn(f"w:{edge}"))
        if element is None:
            element = OxmlElement(f"w:{edge}")
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), size)
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), color)


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)


def set_cant_split(row):
    tr_pr = row._tr.get_or_add_trPr()
    tr_pr.append(OxmlElement("w:cantSplit"))


def set_paragraph_border(paragraph, color: str = "D9D9D9", size: str = "4", side: str = "left"):
    p_pr = paragraph._p.get_or_add_pPr()
    p_bdr = p_pr.find(qn("w:pBdr"))
    if p_bdr is None:
        p_bdr = OxmlElement("w:pBdr")
        p_pr.append(p_bdr)
    element = OxmlElement(f"w:{side}")
    element.set(qn("w:val"), "single")
    element.set(qn("w:sz"), size)
    element.set(qn("w:space"), "6")
    element.set(qn("w:color"), color)
    p_bdr.append(element)


def shade_paragraph(paragraph, fill: str):
    p_pr = paragraph._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    p_pr.append(shd)


def add_hyperlink(paragraph, url: str, text: str | None = None, *, size: float = 11):
    text = text or url
    part = paragraph.part
    relationship_id = part.relate_to(url, RT.HYPERLINK, is_external=True)
    hyperlink = OxmlElement("w:hyperlink")
    hyperlink.set(qn("r:id"), relationship_id)
    new_run = OxmlElement("w:r")
    r_pr = OxmlElement("w:rPr")
    r_fonts = OxmlElement("w:rFonts")
    r_fonts.set(qn("w:ascii"), BODY_FONT)
    r_fonts.set(qn("w:hAnsi"), BODY_FONT)
    r_fonts.set(qn("w:eastAsia"), BODY_EAST_ASIA)
    r_fonts.set(qn("w:cs"), BODY_FONT)
    r_pr.append(r_fonts)
    color = OxmlElement("w:color")
    color.set(qn("w:val"), "0563C1")
    r_pr.append(color)
    underline = OxmlElement("w:u")
    underline.set(qn("w:val"), "single")
    r_pr.append(underline)
    size_el = OxmlElement("w:sz")
    size_el.set(qn("w:val"), str(int(size * 2)))
    r_pr.append(size_el)
    size_cs = OxmlElement("w:szCs")
    size_cs.set(qn("w:val"), str(int(size * 2)))
    r_pr.append(size_cs)
    new_run.append(r_pr)
    text_el = OxmlElement("w:t")
    text_el.text = text
    new_run.append(text_el)
    hyperlink.append(new_run)
    paragraph._p.append(hyperlink)


def add_page_number_footer(section, label: str):
    footer = section.footer
    paragraph = footer.paragraphs[0]
    paragraph.clear()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.LEFT
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(0)
    run = paragraph.add_run(label)
    set_run_font(run, size=9, color=MUTED)
    tab_run = paragraph.add_run()
    tab = OxmlElement("w:ptab")
    tab.set(qn("w:alignment"), "right")
    tab.set(qn("w:relativeTo"), "margin")
    tab.set(qn("w:leader"), "none")
    tab_run._r.append(tab)
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    field_run = OxmlElement("w:r")
    field_text = OxmlElement("w:t")
    field_text.text = "1"
    field_run.append(field_text)
    field.append(field_run)
    paragraph._p.append(field)


def configure_document() -> Document:
    doc = Document()
    section = doc.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(1)
    section.bottom_margin = Inches(1)
    section.left_margin = Inches(1)
    section.right_margin = Inches(1)
    section.header_distance = Inches(0.4)
    section.footer_distance = Inches(0.45)

    normal = doc.styles["Normal"]
    normal.font.name = BODY_FONT
    normal.font.size = Pt(12)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), BODY_EAST_ASIA)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.12

    for style_name, size in (("Heading 1", 15), ("Heading 2", 12.5), ("Title", 19)):
        style = doc.styles[style_name]
        style.font.name = HEADING_FONT
        style.font.size = Pt(size)
        style.font.bold = True
        style.font.color.rgb = BLACK
        r_pr = style._element.get_or_add_rPr()
        r_fonts = r_pr.find(qn("w:rFonts"))
        if r_fonts is None:
            r_fonts = OxmlElement("w:rFonts")
            r_pr.insert(0, r_fonts)
        r_fonts.set(qn("w:ascii"), HEADING_FONT)
        r_fonts.set(qn("w:hAnsi"), HEADING_FONT)
        r_fonts.set(qn("w:eastAsia"), HEADING_EAST_ASIA)
        r_fonts.set(qn("w:cs"), HEADING_FONT)

    title_style = doc.styles["Title"]
    for border in title_style.element.xpath("./w:pPr/w:pBdr/w:bottom"):
        border.set(qn("w:val"), "nil")
    title_style.paragraph_format.space_before = Pt(0)
    title_style.paragraph_format.space_after = Pt(10)
    title_style.paragraph_format.keep_with_next = True

    doc.styles["Heading 1"].paragraph_format.space_before = Pt(13)
    doc.styles["Heading 1"].paragraph_format.space_after = Pt(6)
    doc.styles["Heading 1"].paragraph_format.keep_with_next = True
    doc.styles["Heading 2"].paragraph_format.space_before = Pt(9)
    doc.styles["Heading 2"].paragraph_format.space_after = Pt(4)
    doc.styles["Heading 2"].paragraph_format.keep_with_next = True

    add_page_number_footer(section, "基于贝叶斯网络与变量消元的疾病诊断系统实验报告")

    core = doc.core_properties
    core.title = "基于贝叶斯网络与变量消元的疾病诊断系统实验报告"
    core.subject = "人工智能导论课程实验报告"
    core.author = ""
    core.last_modified_by = ""
    core.keywords = "贝叶斯网络, 变量消元, 疾病诊断, DDXPlus, 知识表达"
    return doc


def add_cover(doc: Document, repo_url: str, pages_url: str):
    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(72)
    course = doc.add_paragraph()
    course.alignment = WD_ALIGN_PARAGRAPH.CENTER
    course.paragraph_format.space_after = Pt(12)
    set_run_font(course.add_run("《人工智能导论》课程实验报告"), size=13, bold=True, color=MUTED)

    title = doc.add_paragraph(style="Title")
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.line_spacing = 1.25
    set_run_font(
        title.add_run("基于贝叶斯网络与变量消元的\n疾病诊断系统实验报告"),
        size=19,
        bold=True,
        color=BLACK,
        name=HEADING_FONT,
        east_asia=HEADING_EAST_ASIA,
    )

    gap = doc.add_paragraph()
    gap.paragraph_format.space_after = Pt(52)

    info = [
        ("课程名称", "人工智能导论"),
        ("实验名称", "知识表达与推理——疾病诊断系统"),
        ("姓名", "________________"),
        ("学号", "________________"),
        ("班级", "________________"),
        ("完成日期", "2026 年 12 月 15 日"),
        ("GitHub 仓库", repo_url),
        ("在线体验", pages_url),
    ]
    table = doc.add_table(rows=len(info), cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    for row_index, (label, value) in enumerate(info):
        row = table.rows[row_index]
        set_cant_split(row)
        label_cell, value_cell = row.cells
        label_cell.width = Inches(1.35)
        value_cell.width = Inches(4.75)
        label_cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        value_cell.vertical_alignment = WD_ALIGN_VERTICAL.CENTER
        set_cell_margins(label_cell, top=75, bottom=75, start=40, end=40)
        set_cell_margins(value_cell, top=75, bottom=75, start=40, end=40)
        p_label = label_cell.paragraphs[0]
        p_label.paragraph_format.space_after = Pt(0)
        set_run_font(p_label.add_run(f"{label}："), size=11.5, bold=True)
        p_value = value_cell.paragraphs[0]
        p_value.paragraph_format.space_after = Pt(0)
        if label in ("GitHub 仓库", "在线体验") and value.startswith("http"):
            add_hyperlink(p_value, value, size=10)
        else:
            set_run_font(p_value.add_run(value), size=11.5)

    bottom = doc.add_paragraph()
    bottom.paragraph_format.space_before = Pt(72)
    bottom.alignment = WD_ALIGN_PARAGRAPH.CENTER
    set_run_font(
        bottom.add_run("仅用于课程教学，不构成医疗建议或临床决策依据"),
        size=10,
        color=MUTED,
    )
    doc.add_page_break()


def add_body_paragraph(doc: Document, text: str, *, first_indent: bool = False):
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.space_after = Pt(6)
    paragraph.paragraph_format.line_spacing = 1.12
    paragraph.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.LEFT
    if first_indent:
        paragraph.paragraph_format.first_line_indent = Inches(0.24)
    add_inline_runs(paragraph, text)
    return paragraph


INLINE_PATTERN = re.compile(
    r"(\*\*.+?\*\*|\*[^*\n]+?\*|`[^`]+?`|\[[^\]]+\]\([^)]+\)|<https?://[^>]+>|https?://[^\s<]+)"
)


def add_inline_runs(paragraph, text: str, *, size: float = 12):
    cursor = 0
    for match in INLINE_PATTERN.finditer(text):
        if match.start() > cursor:
            run = paragraph.add_run(text[cursor : match.start()])
            set_run_font(run, size=size)
        token = match.group(0)
        if token.startswith("**") and token.endswith("**"):
            inner = token[2:-2]
            run = paragraph.add_run(inner)
            set_run_font(run, size=size, bold=True)
        elif token.startswith("*") and token.endswith("*") and not token.startswith("**"):
            inner = token[1:-1]
            run = paragraph.add_run(inner)
            set_run_font(run, size=size, italic=True)
        elif token.startswith("`") and token.endswith("`"):
            run = paragraph.add_run(token[1:-1])
            set_run_font(run, size=size - 1.2, mono=True)
            shade_run(run, "F1F3F5")
        elif token.startswith("[") and "](" in token:
            link_match = re.match(r"\[([^\]]+)\]\(([^)]+)\)", token)
            if link_match:
                add_hyperlink(paragraph, link_match.group(2), link_match.group(1), size=size - 0.5)
        elif token.startswith("<http") and token.endswith(">"):
            add_hyperlink(paragraph, token[1:-1], token[1:-1], size=size - 0.5)
        elif token.startswith("http"):
            trailing = ""
            url = token
            while url and url[-1] in ".,;，。；）)":
                trailing = url[-1] + trailing
                url = url[:-1]
            add_hyperlink(paragraph, url, url, size=size - 0.8)
            if trailing:
                run = paragraph.add_run(trailing)
                set_run_font(run, size=size)
        cursor = match.end()
    if cursor < len(text):
        run = paragraph.add_run(text[cursor:])
        set_run_font(run, size=size)


def add_caption(doc: Document, text: str):
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(2)
    paragraph.paragraph_format.space_after = Pt(9)
    paragraph.paragraph_format.keep_together = True
    clean = text.strip()
    if clean.startswith("*") and clean.endswith("*"):
        clean = clean[1:-1]
    run = paragraph.add_run(clean)
    set_run_font(run, size=10, italic=True, color=MUTED)


def add_picture_block(doc: Document, alt: str, image_path: Path):
    if not image_path.exists():
        raise FileNotFoundError(f"图片不存在：{image_path}")
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(5)
    paragraph.paragraph_format.space_after = Pt(2)
    paragraph.paragraph_format.keep_with_next = True
    run = paragraph.add_run()
    run.add_picture(str(image_path), width=Inches(6.0))


def add_code_block(doc: Document, lines: list[str]):
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.left_indent = Inches(0.18)
    paragraph.paragraph_format.right_indent = Inches(0.12)
    paragraph.paragraph_format.space_before = Pt(3)
    paragraph.paragraph_format.space_after = Pt(8)
    paragraph.paragraph_format.line_spacing = 1.0
    paragraph.paragraph_format.keep_together = True
    shade_paragraph(paragraph, "F5F7FA")
    set_paragraph_border(paragraph, color="D9E0E7", size="6", side="left")
    for index, line in enumerate(lines):
        if index:
            paragraph.add_run().add_break()
        run = paragraph.add_run(line.replace("\t", "    "))
        set_run_font(run, size=9, name=MONO_FONT, east_asia=BODY_EAST_ASIA, mono=True)


def add_quote(doc: Document, lines: list[str]):
    paragraph = doc.add_paragraph()
    paragraph.paragraph_format.left_indent = Inches(0.15)
    paragraph.paragraph_format.right_indent = Inches(0.1)
    paragraph.paragraph_format.space_before = Pt(3)
    paragraph.paragraph_format.space_after = Pt(8)
    shade_paragraph(paragraph, "FFF8E8")
    set_paragraph_border(paragraph, color="D89A2B", size="12", side="left")
    add_inline_runs(paragraph, " ".join(lines), size=11.5)


def parse_markdown_table(lines: list[str]):
    rows = []
    alignments = []
    for line in lines:
        stripped = line.strip().strip("|")
        cells = [cell.strip() for cell in stripped.split("|")]
        if all(re.fullmatch(r":?-{3,}:?", cell.replace(" ", "")) for cell in cells):
            for cell in cells:
                left = cell.startswith(":")
                right = cell.endswith(":")
                if right and not left:
                    alignments.append(WD_ALIGN_PARAGRAPH.RIGHT)
                elif left and not right:
                    alignments.append(WD_ALIGN_PARAGRAPH.LEFT)
                elif left and right:
                    alignments.append(WD_ALIGN_PARAGRAPH.CENTER)
                else:
                    alignments.append(WD_ALIGN_PARAGRAPH.LEFT)
        else:
            rows.append(cells)
    return rows, alignments


def add_markdown_table(doc: Document, lines: list[str]):
    rows, alignments = parse_markdown_table(lines)
    if not rows:
        return
    columns = max(len(row) for row in rows)
    table = doc.add_table(rows=len(rows), cols=columns)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    set_table_borders(table, color="000000", size="4")
    font_size = 9.2 if columns >= 6 else 10.2
    usable_width = 6.5
    if columns >= 6:
        widths = [1.34] + [(usable_width - 1.34) / (columns - 1)] * (columns - 1)
    elif columns == 4:
        widths = [1.55, 1.45, 1.25, 2.25] if "疾病" in rows[0][0] else [2.1, 1.6, 1.35, 1.45]
    elif columns == 3:
        widths = [1.75, 2.15, 2.6]
    elif columns == 2:
        widths = [3.25, 3.25]
    else:
        widths = [usable_width / columns] * columns
    widths = (widths + [usable_width / columns] * columns)[:columns]

    row_count = len(rows)
    for row_index, values in enumerate(rows):
        row = table.rows[row_index]
        set_cant_split(row)
        if row_index == 0:
            set_repeat_table_header(row)
        if row_index in (0, 1):
            # Keep the header row together with its first data row.
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    paragraph.paragraph_format.keep_with_next = True
        for column_index in range(columns):
            cell = row.cells[column_index]
            cell.width = Inches(widths[column_index])
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            set_cell_margins(cell, top=70, bottom=70, start=75, end=75)
            value = values[column_index] if column_index < len(values) else ""
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(0)
            paragraph.paragraph_format.line_spacing = 1.0
            alignment = alignments[column_index] if column_index < len(alignments) else WD_ALIGN_PARAGRAPH.LEFT
            if row_index == 0:
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
                run = paragraph.add_run(value.replace("**", ""))
                set_run_font(run, size=font_size, bold=True, color=BLACK)
            else:
                paragraph.alignment = alignment
                add_inline_runs(paragraph, value, size=font_size)
    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(2)
    spacer.paragraph_format.line_spacing = 1.0


def is_special_block_start(line: str) -> bool:
    stripped = line.strip()
    return (
        not stripped
        or stripped.startswith("```")
        or stripped.startswith("|")
        or stripped.startswith("![")
        or stripped.startswith(">")
        or stripped.startswith("## ")
        or stripped.startswith("### ")
        or stripped == "---"
    )


def add_markdown_body(doc: Document, markdown: str, source_dir: Path):
    lines = markdown.splitlines()
    start_index = 0
    for index, line in enumerate(lines):
        if line.strip() == "## 摘要":
            start_index = index
            break
    lines = lines[start_index:]
    index = 0
    while index < len(lines):
        raw_line = lines[index]
        line = raw_line.strip()
        if not line or line == "---":
            index += 1
            continue

        if line.startswith("```"):
            code_lines = []
            index += 1
            while index < len(lines) and not lines[index].strip().startswith("```"):
                code_lines.append(lines[index].rstrip())
                index += 1
            index += 1
            add_code_block(doc, code_lines)
            continue

        if line.startswith("![") and "](" in line:
            match = re.match(r"!\[(.*?)\]\((.*?)\)", line)
            if match:
                alt, relative = match.groups()
                add_picture_block(doc, alt, (source_dir / relative).resolve())
                index += 1
                # The following italic line is the figure caption.
                lookahead = index
                while lookahead < len(lines) and not lines[lookahead].strip():
                    lookahead += 1
                if lookahead < len(lines):
                    candidate = lines[lookahead].strip()
                    if candidate.startswith("*") and candidate.endswith("*"):
                        add_caption(doc, candidate)
                        index = lookahead + 1
                        continue
                doc.add_paragraph().paragraph_format.space_after = Pt(5)
                continue

        if line.startswith("|"):
            table_lines = []
            while index < len(lines) and lines[index].strip().startswith("|"):
                table_lines.append(lines[index].strip())
                index += 1
            add_markdown_table(doc, table_lines)
            continue

        if line.startswith(">"):
            quote_lines = []
            while index < len(lines) and lines[index].strip().startswith(">"):
                quote_lines.append(lines[index].strip()[1:].strip())
                index += 1
            add_quote(doc, quote_lines)
            continue

        if line.startswith("### "):
            paragraph = doc.add_paragraph(style="Heading 2")
            add_inline_runs(paragraph, line[4:], size=12.5)
            for run in paragraph.runs:
                set_run_font(
                    run,
                    size=12.5,
                    bold=True,
                    color=BLACK,
                    name=HEADING_FONT,
                    east_asia=HEADING_EAST_ASIA,
                )
            index += 1
            continue

        if line.startswith("## "):
            if line[3:].startswith(("2. 数据集与问题定义", "5. 系统运行与界面展示")):
                doc.add_page_break()
            paragraph = doc.add_paragraph(style="Heading 1")
            add_inline_runs(paragraph, line[3:], size=15)
            for run in paragraph.runs:
                set_run_font(
                    run,
                    size=15,
                    bold=True,
                    color=BLACK,
                    name=HEADING_FONT,
                    east_asia=HEADING_EAST_ASIA,
                )
            index += 1
            continue

        if line.startswith("- "):
            while index < len(lines) and lines[index].strip().startswith("- "):
                item_text = lines[index].strip()[2:]
                paragraph = doc.add_paragraph(style="List Bullet")
                paragraph.paragraph_format.space_after = Pt(3)
                paragraph.paragraph_format.line_spacing = 1.1
                add_inline_runs(paragraph, item_text, size=11.5)
                index += 1
            continue

        numbered_match = re.match(r"^(\d+)\.\s+(.*)$", line)
        if numbered_match:
            while index < len(lines):
                match = re.match(r"^(\d+)\.\s+(.*)$", lines[index].strip())
                if not match:
                    break
                number, item_text = match.groups()
                paragraph = doc.add_paragraph()
                paragraph.paragraph_format.left_indent = Inches(0.3)
                paragraph.paragraph_format.first_line_indent = Inches(-0.3)
                paragraph.paragraph_format.space_after = Pt(4)
                paragraph.paragraph_format.line_spacing = 1.1
                number_run = paragraph.add_run(f"{number}. ")
                set_run_font(number_run, size=11.5, bold=True)
                add_inline_runs(paragraph, item_text, size=11.5)
                index += 1
            continue

        # Normal paragraph: collect until a blank or another block type.
        paragraph_lines = [line]
        index += 1
        while index < len(lines):
            next_line = lines[index].strip()
            if not next_line or is_special_block_start(lines[index]):
                break
            if re.match(r"^\d+\.\s+", next_line) or next_line.startswith("- "):
                break
            paragraph_lines.append(next_line)
            index += 1
        add_body_paragraph(doc, " ".join(paragraph_lines), first_indent=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default="待上传后填写")
    parser.add_argument("--pages", default="待部署后填写")
    args = parser.parse_args()

    markdown = REPORT_MD.read_text(encoding="utf-8")
    markdown = markdown.replace("{{REPO_URL}}", args.repo).replace("{{PAGES_URL}}", args.pages)
    doc = configure_document()
    add_cover(doc, args.repo, args.pages)
    add_markdown_body(doc, markdown, REPORT_MD.parent)
    doc.save(REPORT_DOCX)
    print(f"Built {REPORT_DOCX}")


if __name__ == "__main__":
    main()
