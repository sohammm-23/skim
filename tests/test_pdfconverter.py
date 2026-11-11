import os
from src.datatransporter.pdfconverter import PdfConverter, PDF_DIR


SAMPLE = """**Summary**
- point one with ==emphasis==
- <br> tag inside a line
9 | item <para> with angle <brackets> & ampersand
"""


def test_pdf_generated_to_project_relative_dir(tmp_path, monkeypatch):
    monkeypatch.setattr("src.datatransporter.pdfconverter.PDF_DIR", str(tmp_path / "results"))
    src = tmp_path / "notes.txt"
    src.write_text(SAMPLE, encoding="utf-8")

    pdf = PdfConverter().pdfconverter(file_path=str(src))

    assert os.path.exists(pdf), "PDF file must exist"
    assert pdf.endswith(".pdf")
    # nothing under the old Windows path
    assert "C:\\" not in pdf
    with open(pdf, "rb") as f:
        assert f.read(5) == b"%PDF-", "must be a real PDF"


def test_empty_pdf_content_does_not_crash(tmp_path, monkeypatch):
    monkeypatch.setattr("src.datatransporter.pdfconverter.PDF_DIR", str(tmp_path))
    src = tmp_path / "notes.txt"
    src.write_text("", encoding="utf-8")
    assert os.path.exists(PdfConverter().pdfconverter(file_path=str(src)))
