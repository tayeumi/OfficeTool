"""Dung file Word tu PDF so (co san lop chu) - khong dung AI (2026-12-10).

pdf2docx doc truc tiep chu, font, co chu, vi tri, bang (ke ca o gop, mau nen)
tu file PDF nen ket qua giong ban goc hon han OCR. Trang scan KHONG di qua day
(xem ocr.processor.ts - trang scan gui AI noi bo).

Cach goi (OfficeTool goi qua child_process, ket qua bao bang ma thoat):
  python pdf2docx_tool.py convert <in.pdf> <out.docx> [chi_so_trang,...]
      chi_so_trang tinh tu 0, bo trong = ca file
  python pdf2docx_tool.py compose <out.docx> <part1.docx> <part2.docx> ...
      ghep cac phan theo dung thu tu (PDF lan trang so + trang scan)
"""

import logging
import sys
import warnings


def convert(src, dst, pages_arg=None):
    from pdf2docx import Converter

    pages = [int(p) for p in pages_arg.split(",")] if pages_arg else None
    cv = Converter(src)
    try:
        # multi_processing tat: worker cua OfficeTool da chay song song job.
        cv.convert(dst, pages=pages)
    finally:
        cv.close()


def compose(dst, parts):
    from docx import Document
    from docxcompose.composer import Composer

    from copy import deepcopy
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    master = Document(parts[0])
    composer = Composer(master)
    body = master.element.body
    for part in parts[1:]:
        doc = Document(part)
        # docxcompose KHONG mang theo sectPr cuoi body cua file ghep vao (kho
        # giay/le cua section cuoi bi mat - trang scan doc bi gop vao section
        # ngang). Tu lam: (1) dong section cuoi hien tai bang 1 doan chua ban
        # sao sectPr chung, (2) ghep, (3) sectPr chung = sectPr cuoi cua phan moi.
        body_sect = body.find(qn("w:sectPr"))
        closing = OxmlElement("w:p")
        ppr = OxmlElement("w:pPr")
        ppr.append(deepcopy(body_sect))
        closing.append(ppr)
        body_sect.addprevious(closing)

        start = len(body) - 1  # phan tu cuoi cua body la sectPr chung
        composer.append(doc)

        new_sect = deepcopy(doc.element.body.find(qn("w:sectPr")))
        # r:id header/footer thuoc file goc, sang file ghep se tro sai -> bo.
        for ref in new_sect.findall(qn("w:headerReference")) + new_sect.findall(
            qn("w:footerReference")
        ):
            new_sect.remove(ref)
        body.replace(body.find(qn("w:sectPr")), new_sect)
        _start_on_new_page(body, start)
    composer.save(dst)


def _start_on_new_page(body, start):
    """Section dau tien cua phan vua ghep phai bat dau o trang moi.

    pdf2docx dung section "continuous" - ghep noi tiep thi dau phan sau bi don
    len cuoi trang cua phan truoc. Kieu bat dau cua 1 section nam trong sectPr
    KET THUC section do = sectPr dau tien xuat hien trong phan vua ghep (hoac
    sectPr chung cuoi body).
    """
    from docx.oxml.ns import qn
    from docx.oxml import OxmlElement

    sect = None
    for el in list(body)[start:]:
        found = el if el.tag == qn("w:sectPr") else el.find(qn("w:pPr") + "/" + qn("w:sectPr"))
        if found is not None:
            sect = found
            break
    if sect is None:
        return
    typ = sect.find(qn("w:type"))
    if typ is None:
        typ = OxmlElement("w:type")
        sect.insert(0, typ)
    typ.set(qn("w:val"), "nextPage")


def main(argv):
    warnings.filterwarnings("ignore")
    logging.disable(logging.CRITICAL)  # pdf2docx log tung trang ra stdout/stderr
    if len(argv) >= 3 and argv[0] == "convert":
        convert(argv[1], argv[2], argv[3] if len(argv) > 3 else None)
    elif len(argv) >= 3 and argv[0] == "compose":
        compose(argv[1], argv[2:])
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
