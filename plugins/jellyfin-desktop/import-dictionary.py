"""Build a local read-only lookup index from a Yomitan format 3 dictionary."""

import json
import re
import sqlite3
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile


def main(output, archives):
    output = Path(output)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        database = Path(temp, "dictionary.sqlite")
        connection = sqlite3.connect(database)
        try:
            with connection:
                connection.execute("CREATE TABLE terms (term TEXT, dictionary TEXT, glosses TEXT)")
                for archive in archives:
                    import_archive(connection, archive)
                connection.execute("CREATE INDEX terms_by_word ON terms(term)")
        finally:
            connection.close()
        database.replace(output)


def import_archive(connection, archive):
    with ZipFile(archive) as source:
        index_file = source.getinfo("index.json")
        if index_file.file_size > 1024 * 1024:
            raise ValueError(f"Dictionary metadata is too large: {archive}")
        index = json.loads(source.read(index_file))
        if index.get("format") != 3 or not isinstance(index.get("title"), str):
            raise ValueError(f"Expected a Yomitan format 3 dictionary: {archive}")
        banks = [entry for entry in source.infolist() if re.fullmatch(r"term_bank_\d+\.json", entry.filename)]
        if not banks or sum(entry.file_size for entry in banks) > 1024**3:
            raise ValueError(f"Missing or oversized term banks: {archive}")
        for bank in banks:
            if bank.file_size > 128 * 1024**2:
                raise ValueError(f"Oversized term bank: {bank.filename}")
            entries = json.loads(source.read(bank))
            connection.executemany("INSERT INTO terms VALUES (?, ?, ?)", (
                (row[0].replace("’", "'").lower(), index["title"], json.dumps(row[5], ensure_ascii=False))
                for row in entries
                if isinstance(row, list) and len(row) >= 6 and isinstance(row[0], str) and isinstance(row[5], list)
            ))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2:])
