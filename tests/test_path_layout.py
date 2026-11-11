import os

from src.datatransporter import youtudedata as ytmod
from src.components import notes_generator as ngmod
from src.components import text_generater as tgmod


def test_youtube_output_folder_is_project_relative():
    path = ytmod.OUTPUT_FOLDER
    assert not path.startswith("C:")
    assert path.endswith(os.path.join("data", "youtube"))


def test_notes_dir_is_project_relative():
    assert not str(ngmod.NOTES_DIR).startswith("C:")
    assert str(ngmod.NOTES_DIR).endswith(os.path.join("data", "notes"))


def test_all_src_modules_import_cleanly():
    import src.datatransporter.pdfconverter  # noqa: F401
    import src.components.notes_generator    # noqa: F401
    import src.components.text_generater     # noqa: F401
    import src.datatransporter.youtudedata   # noqa: F401
