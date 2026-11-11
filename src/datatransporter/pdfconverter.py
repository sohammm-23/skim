from src.utils.exception import CustomException
from src.utils.logger import logging

from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.pagesizes import letter
from xml.sax.saxutils import escape as xml_escape, unescape as xml_unescape
import os
import sys
from datetime import datetime

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PDF_DIR = os.path.join(BASE_DIR, "data", "results")

class PdfConverter:
    def __init__(self):
        pass

    def pdfconverter(self, file_path):
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                input_text = f.read()

            # convert breaks + strip markdown first
            input_text = input_text.replace("**", "")
            input_text = input_text.replace("_", "")
            input_text = input_text.replace("`", "")
            input_text = xml_unescape(input_text)
            input_text = input_text.replace("<br>", "\n").replace("<br/>", "\n").replace("<br />", "\n")
            timestamp = datetime.now().strftime("%Y_%m_%d_%H_%M_%S")
            os.makedirs(PDF_DIR, exist_ok=True)
            output_pdf_path = os.path.join(PDF_DIR, f"{timestamp}.pdf")
            styles = getSampleStyleSheet()
            doc = SimpleDocTemplate(output_pdf_path, pagesize=letter)

            story = []
            for line in input_text.split("\n"):
                clean = xml_escape(line)
                if not clean.strip():
                    continue
                story.append(Paragraph(clean, styles["Normal"]))
                story.append(Spacer(1, 12))
            doc.build(story)

            logging.info(f"PDF generated at: {output_pdf_path}")
            print(f"PDF saved at: {output_pdf_path}")
            return output_pdf_path

        except Exception as e:
            raise CustomException(e, sys)


if __name__ == "__main__":
    converter = PdfConverter()
    converter.pdfconverter(
        file_path=r"C:\mini_project\data\generated_notes.txt"
    )
