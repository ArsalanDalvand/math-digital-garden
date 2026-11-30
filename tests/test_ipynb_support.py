"""Backend TDD tests for Jupyter Notebook (.ipynb) import, indexing, and search snippets."""

from __future__ import annotations

import io
import json
import zipfile
from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from backend.app.discovery import extract_search_snippet
from backend.app.jupyter import extract_ipynb_index_data, is_ipynb_content
from backend.app.library_import import extract_zip_archive, ingest_directory_to_library
from backend.app.library_models import LibraryItem, LibraryRevision
from backend.app.manage import scan_vault
from backend.app.models import CanonicalNote, User
from backend.app.note_indexing import reindex_all_notes
from backend.app.workspace import digest

SAMPLE_NB = json.dumps(
    {
        "nbformat": 4,
        "nbformat_minor": 5,
        "metadata": {
            "kernelspec": {"display_name": "Python 3", "language": "python", "name": "python3"},
            "tags": ["پایتون", "حلقه‌ها"],
        },
        "cells": [
            {
                "cell_type": "markdown",
                "metadata": {},
                "source": [
                    "# حلقه و تکرار در پایتون\n",
                    "این درس به [[لیست‌ها در پایتون]] مرتبط است.\n",
                ],
            },
            {
                "cell_type": "code",
                "execution_count": 1,
                "metadata": {},
                "source": ["for i in range(3):\n", "    print(i * i)\n"],
                "outputs": [
                    {"output_type": "stream", "name": "stdout", "text": ["0\n", "1\n", "4\n"]},
                    {
                        "output_type": "display_data",
                        "metadata": {},
                        "data": {"image/png": "AAAA" * 200},
                    },
                ],
            },
        ],
    },
    ensure_ascii=False,
)


def test_ipynb_detection_and_index_extraction():
    assert is_ipynb_content(SAMPLE_NB) is True
    assert is_ipynb_content("# Markdown title") is False
    assert is_ipynb_content('{"nodes": [], "edges": []}') is False

    fm, search_text, wikilinks = extract_ipynb_index_data(SAMPLE_NB)
    assert fm.get("format") == "ipynb"
    assert "پایتون" in fm.get("tags", [])
    assert "حلقه و تکرار در پایتون" in search_text
    assert "for i in range(3):" in search_text
    assert "AAAA" * 10 not in search_text
    assert "لیست‌ها در پایتون" in wikilinks


def test_extract_search_snippet_reads_notebook_cells_instead_of_raw_json():
    snippet = extract_search_snippet(SAMPLE_NB, "تکرار")
    assert "تکرار" in snippet
    assert '"nbformat"' not in snippet
    assert '"cell_type"' not in snippet


def test_scan_vault_includes_ipynb_notes(tmp_path):
    vault = tmp_path / "python-bp"
    chapter = vault / "01-basics"
    chapter.mkdir(parents=True)
    (chapter / "01-loops.ipynb").write_text(SAMPLE_NB, encoding="utf-8")
    (chapter / "02-lists.md").write_text("# لیست‌ها در پایتون\nمتن", encoding="utf-8")

    notes = scan_vault(vault, "bp", "python-bp")
    paths = [n["relative_path"] for n in notes]
    assert "python-bp/01-basics/01-loops.ipynb" in paths
    assert "python-bp/01-basics/02-lists.md" in paths
    nb_entry = next(n for n in notes if n["relative_path"].endswith(".ipynb"))
    assert nb_entry["title"] == "01-loops"
    assert nb_entry["current_content"] == SAMPLE_NB


@asynccontextmanager
async def sqlite_session(tmp_path):
    engine = create_engine("sqlite:///" + str(tmp_path / "ipynb.sqlite"))
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE IF NOT EXISTS canonical_notes ("
            "id CHAR(32) PRIMARY KEY, "
            "slug VARCHAR(255) UNIQUE NOT NULL, "
            "title VARCHAR(500) NOT NULL, "
            "book_slug VARCHAR(100) NOT NULL, "
            "chapter_slug VARCHAR(100) NOT NULL, "
            "relative_path VARCHAR(500) NOT NULL, "
            "current_content TEXT NOT NULL, "
            "current_hash VARCHAR(64) NOT NULL, "
            "updated_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL, "
            "frontmatter JSON DEFAULT '{}' NOT NULL, "
            "search_vector TEXT, "
            "rendered_html TEXT, "
            "render_meta JSON DEFAULT '{}' NOT NULL, "
            "render_version INTEGER DEFAULT 0 NOT NULL)"
        )
        conn.exec_driver_sql(
            "CREATE TABLE IF NOT EXISTS note_edges ("
            "id CHAR(32) PRIMARY KEY, "
            "source_note_id CHAR(32) NOT NULL, "
            "target_note_id CHAR(32) NOT NULL, "
            "relation_type VARCHAR(64) NOT NULL, "
            "edge_source VARCHAR(32) NOT NULL, "
            "created_at DATETIME DEFAULT CURRENT_TIMESTAMP NOT NULL)"
        )
    for tbl in (
        User.__table__,
        LibraryItem.__table__,
        LibraryRevision.__table__,
    ):
        tbl.create(engine)

    class AsyncShim:
        def __init__(self, sess: Session):
            self.sess = sess

        def add(self, obj):
            self.sess.add(obj)

        def add_all(self, objs):
            self.sess.add_all(objs)

        def get_bind(self):
            return self.sess.get_bind()

        async def flush(self):
            self.sess.flush()

        async def commit(self):
            self.sess.commit()

        async def execute(self, stmt, *args, **kwargs):
            return self.sess.execute(stmt, *args, **kwargs)

        async def scalar(self, stmt, *args, **kwargs):
            return self.sess.scalar(stmt, *args, **kwargs)

        async def scalars(self, stmt, *args, **kwargs):
            return self.sess.scalars(stmt, *args, **kwargs)

    with Session(engine) as sess:
        yield AsyncShim(sess)
    engine.dispose()


@pytest.mark.asyncio
async def test_zip_extract_and_ingest_preserve_ipynb_losslessly(tmp_path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("bp-course/lesson1.ipynb", SAMPLE_NB)
        zf.writestr("bp-course/لیست‌ها در پایتون.md", "# لیست‌ها\nتوضیح")
    extract_dir = tmp_path / "unzipped"
    extract_dir.mkdir()
    count = extract_zip_archive(buf.getvalue(), str(extract_dir))
    assert count == 2

    async with sqlite_session(tmp_path) as db:
        user = User(id=uuid4(), email="bp@example.org", role="student", password_hash="x")
        db.add(user)
        root = LibraryItem(
            user_id=user.id,
            parent_id=None,
            kind="folder",
            title="مبانی برنامه‌نویسی",
            content="",
            current_hash=digest(""),
        )
        db.add(root)
        await db.flush()

        stats = await ingest_directory_to_library(db, user.id, str(extract_dir), root)
        assert stats["added"] >= 3
        items = (
            await db.scalars(select(LibraryItem).where(LibraryItem.user_id == user.id))
        ).all()
        nb_item = next(i for i in items if i.kind == "note" and i.title == "lesson1")
        assert nb_item.content == SAMPLE_NB


@pytest.mark.asyncio
async def test_reindex_all_notes_indexes_ipynb_frontmatter_and_edges(tmp_path):
    async with sqlite_session(tmp_path) as db:
        n1 = CanonicalNote(
            id=uuid4(),
            slug="bp-lists",
            title="لیست‌ها در پایتون",
            book_slug="python-bp",
            chapter_slug="01-basics",
            relative_path="python-bp/01-basics/lists.md",
            current_content="# لیست‌ها در پایتون\nمتن",
            current_hash=digest("lists"),
            frontmatter={},
            render_meta={},
            render_version=0,
        )
        n2 = CanonicalNote(
            id=uuid4(),
            slug="bp-loops",
            title="حلقه و تکرار",
            book_slug="python-bp",
            chapter_slug="01-basics",
            relative_path="python-bp/01-basics/loops.ipynb",
            current_content=SAMPLE_NB,
            current_hash=digest(SAMPLE_NB),
            frontmatter={},
            render_meta={},
            render_version=0,
        )
        db.add_all([n1, n2])
        await db.flush()

        stats = await reindex_all_notes(db)
        assert stats["notes"] == 2
        assert stats["edges"] >= 1
        assert n2.frontmatter.get("format") == "ipynb"
