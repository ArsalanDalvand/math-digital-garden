import importlib
from argparse import Namespace
from hashlib import sha256
from types import SimpleNamespace
from uuid import uuid4

import pytest


def test_vault_scanner_keeps_exact_bytes_and_excludes_hidden_symlinks(tmp_path):
    manage = importlib.import_module("backend.app.manage")
    root = tmp_path / "vault"
    root.mkdir()
    raw = "---\r\ntags: [math]\r\n---\n> [!PROOF]\n> $\\frac{a}{b}$\r\n"
    (root / "اثبات.md").write_bytes(raw.encode())
    (root / ".secret.md").write_text("private")
    (root / "link.md").symlink_to(root / "اثبات.md")
    (root / ".obsidian").mkdir()
    (root / ".obsidian" / "secret.md").write_text("private")
    records = manage.scan_vault(root, "math1", "ریاضی۱")
    assert len(records) == 1
    assert records[0]["current_content"].encode() == raw.encode()
    assert records[0]["relative_path"] == "vault/اثبات.md"
    assert records[0]["slug"].startswith("math1-")


def test_copy_assets_update_mode_preserves_safety_and_updates_when_enabled(tmp_path, monkeypatch):
    manage = importlib.import_module("backend.app.manage")
    monkeypatch.setattr(manage, "__file__", str(tmp_path / "backend/app/manage.py"))
    (tmp_path / "frontend/src/lib").mkdir(parents=True)
    root = tmp_path / "vault"
    root.mkdir()
    img = root / "diagram.png"
    img.write_bytes(b"v1-bytes")

    assert manage.copy_assets(root) == 1
    dest = tmp_path / "frontend/public/vault/vault/diagram.png"
    assert dest.read_bytes() == b"v1-bytes"

    img.write_bytes(b"v2-bytes")
    with pytest.raises(ValueError, match="Existing asset differs"):
        manage.copy_assets(root, update=False)
    assert dest.read_bytes() == b"v1-bytes"

    assert manage.copy_assets(root, update=True) == 1
    assert dest.read_bytes() == b"v2-bytes"
    manifest = tmp_path / "frontend/src/lib/vault-assets.json"
    assert "vault/vault/diagram.png" in manifest.read_text(encoding="utf-8")


async def test_import_vault_update_upserts_in_place_and_invalidates_vectors(
    tmp_path, monkeypatch, capsys
):
    manage = importlib.import_module("backend.app.manage")
    monkeypatch.setattr(manage, "__file__", str(tmp_path / "backend/app/manage.py"))
    (tmp_path / "frontend/src/lib").mkdir(parents=True)
    root = tmp_path / "vault"
    root.mkdir()
    note_file = root / "قضیه.md"
    old_content = "# قضیه قدیم\n"
    new_content = "# قضیه جدید\n$x^2$\n"
    note_file.write_text(new_content, encoding="utf-8")

    fixed_id = uuid4()
    existing = SimpleNamespace(
        id=fixed_id,
        slug="math1-preserved-slug",
        title="قضیه قدیم",
        book_slug="math1",
        chapter_slug="فهرست",
        relative_path="vault/قضیه.md",
        current_content=old_content,
        current_hash=sha256(old_content.encode()).hexdigest(),
        updated_at=None,
    )
    invalidated = []

    async def fake_invalidate(db, note_id, user_id):
        invalidated.append((note_id, user_id))

    class FakeDB:
        def __init__(self):
            self.committed = 0

        async def scalar(self, query):
            return existing

        async def commit(self):
            self.committed += 1

    fake_db = FakeDB()

    async def fake_session():
        yield fake_db

    monkeypatch.setattr(manage, "get_session", fake_session)
    monkeypatch.setattr(manage, "invalidate_vectors", fake_invalidate, raising=False)

    # Without --update: report conflict and preserve existing row
    await manage.run(
        Namespace(
            command="import-vault", path=str(root), prefix="math1", book="math1", update=False
        )
    )
    out1 = capsys.readouterr().out
    assert '"conflicts": 1' in out1
    assert existing.current_content == old_content
    assert invalidated == []

    # With --update: update in place without altering id or slug
    await manage.run(
        Namespace(command="import-vault", path=str(root), prefix="math1", book="math1", update=True)
    )
    out2 = capsys.readouterr().out
    assert '"updated": 1' in out2
    assert existing.id == fixed_id
    assert existing.slug == "math1-preserved-slug"
    assert existing.current_content == new_content
    assert existing.current_hash == sha256(new_content.encode()).hexdigest()
    assert invalidated == [(fixed_id, None)]
    assert fake_db.committed == 2


def test_vault_scanner_and_copy_assets_exclude_underscore_dirs_and_parse_order_yaml(
    tmp_path, monkeypatch
):
    manage = importlib.import_module("backend.app.manage")
    monkeypatch.setattr(manage, "__file__", str(tmp_path / "backend/app/manage.py"))
    (tmp_path / "frontend/src/lib").mkdir(parents=True)

    root = tmp_path / "algebra-vault"
    root.mkdir()
    (root / "README.md").write_text("# Ignore me\n", encoding="utf-8")
    (root / "00-MOC.md").write_text("# نقشه راه کلان\n", encoding="utf-8")

    raw_dir = root / "_raw"
    raw_dir.mkdir()
    (raw_dir / "ocr-scan.md").write_text("# خام OCR\n", encoding="utf-8")
    (raw_dir / "scan.png").write_bytes(b"raw-scan-bytes")

    pipe_dir = root / "_pipeline"
    pipe_dir.mkdir()
    (pipe_dir / "manifest.md").write_text("# مانیفست\n", encoding="utf-8")

    ch1 = root / "01-groups"
    ch1.mkdir()
    (ch1 / "a-group.md").write_text("# تعریف گروه\n", encoding="utf-8")
    (ch1 / "b-subgroup.md").write_text("# زیرگروه\n", encoding="utf-8")
    (ch1 / "_draft.md").write_text("# پیش‌نویس خصوصی\n", encoding="utf-8")
    (ch1 / "diagram.png").write_bytes(b"pub-diagram")

    (root / "_order.yaml").write_text(
        'title: "جبر مجرد"\n'
        'book_slug: "abstract-algebra"\n'
        'entry: "00-MOC"\n'
        "order:\n"
        '  - "00-MOC"\n'
        '  - "01-groups"\n'
        "exclude:\n"
        '  - "README.md"\n',
        encoding="utf-8",
    )
    (ch1 / "_order.yaml").write_text(
        'title: "فصل اول: گروه‌ها"\n'
        "order:\n"
        '  - "b-subgroup"\n'
        '  - "a-group"\n',
        encoding="utf-8",
    )

    records = manage.scan_vault(root, "alg", "")
    rel_paths = [r["relative_path"] for r in records]
    assert "algebra-vault/README.md" not in rel_paths
    assert "algebra-vault/_raw/ocr-scan.md" not in rel_paths
    assert "algebra-vault/_pipeline/manifest.md" not in rel_paths
    assert "algebra-vault/01-groups/_draft.md" not in rel_paths
    assert len(records) == 3

    by_rel = {r["relative_path"]: r for r in records}
    moc = by_rel["algebra-vault/00-MOC.md"]
    assert moc["book_slug"] == "abstract-algebra"
    assert moc["render_meta"]["nav"]["book_title"] == "جبر مجرد"
    assert moc["render_meta"]["nav"]["is_entry"] is True
    assert moc["render_meta"]["nav"]["ranks"] == [0]

    sub = by_rel["algebra-vault/01-groups/b-subgroup.md"]
    grp = by_rel["algebra-vault/01-groups/a-group.md"]
    assert sub["render_meta"]["nav"]["ranks"] == [1, 0]
    assert grp["render_meta"]["nav"]["ranks"] == [1, 1]
    assert sub["render_meta"]["nav"]["folder_titles"]["01-groups"] == "فصل اول: گروه‌ها"

    copied = manage.copy_assets(root)
    assert copied == 1
    assert (tmp_path / "frontend/public/vault/algebra-vault/01-groups/diagram.png").exists()
    assert not (tmp_path / "frontend/public/vault/algebra-vault/_raw/scan.png").exists()


def test_vault_scanner_parses_umko_v2_course_yaml_bilingual_fa_and_en(tmp_path):
    manage = importlib.import_module("backend.app.manage")

    course_yaml_template = (
        "schema_version: 2.0.0\n"
        "course_slug: foundations-to-topology\n"
        "title_fa: از منطق و برهان تا توپولوژی متری\n"
        'lang: "{lang}"\n'
        'overview: "overview"\n'
        "exclude:\n"
        "  - README.md\n"
        "chapters:\n"
        "  - id: ch00-foundations\n"
        "    title_fa: چارچوب نظری\n"
        "    title_en: Foundational Framework\n"
        "    atoms:\n"
        "      - theory-foundations-to-topology\n"
        "  - id: ch01-sentential-logic\n"
        "    title_fa: فصل ۱ منطق گزاره‌ای\n"
        "    handout: ch01-sentential-logic-handout\n"
        "    cheatsheet: ch01-cheatsheet\n"
        "    atoms:\n"
        "      - deductive-validity\n"
    )

    def make_locale_vault(lang: str):
        root = tmp_path / lang
        root.mkdir()
        (root / "course.yaml").write_text(
            course_yaml_template.format(lang=lang), encoding="utf-8"
        )
        (root / "README.md").write_text("# ignored\n", encoding="utf-8")
        (root / "overview.md").write_text(
            "---\n"
            "uid: MK-OV1\n"
            "slug: overview\n"
            f"lang: {lang}\n"
            "title_fa: نقشهٔ راه دوره\n"
            "title_en: Course Overview\n"
            "slogan_fa: شعار فارسی\n"
            "slogan_en: English slogan\n"
            "---\n"
            "# Overview\n",
            encoding="utf-8",
        )
        (root / "theory-foundations-to-topology.md").write_text(
            "---\n"
            "uid: MK-TH1\n"
            "slug: theory-foundations-to-topology\n"
            f"lang: {lang}\n"
            "title_fa: چارچوب نظری\n"
            "title_en: Foundational Theory\n"
            "---\n"
            "# Theory\n",
            encoding="utf-8",
        )
        ch1 = root / "ch01-sentential-logic"
        ch1.mkdir()
        (ch1 / "ch01-sentential-logic-handout.md").write_text(
            "---\n"
            "uid: MK-H1\n"
            "slug: ch01-sentential-logic-handout\n"
            f"lang: {lang}\n"
            "title_fa: درسنامه فصل ۱\n"
            "title_en: Chapter 1 Handout\n"
            "---\n",
            encoding="utf-8",
        )
        (ch1 / "deductive-validity.md").write_text(
            "---\n"
            "uid: MK-A1\n"
            "slug: deductive-validity\n"
            f"lang: {lang}\n"
            "title_fa: اعتبار استنتاجی\n"
            "title_en: Deductive Validity\n"
            "---\n",
            encoding="utf-8",
        )
        (ch1 / "ch01-cheatsheet.md").write_text(
            "---\n"
            "uid: MK-C1\n"
            "slug: ch01-cheatsheet\n"
            f"lang: {lang}\n"
            "title_fa: برگه تقلب ۱\n"
            "title_en: Chapter 1 Cheatsheet\n"
            "---\n",
            encoding="utf-8",
        )
        return root

    fa_root = make_locale_vault("fa")
    en_root = make_locale_vault("en")

    fa_notes = manage.scan_vault(fa_root, "ftt")
    en_notes = manage.scan_vault(en_root, "ftt")
    assert len(fa_notes) == 5
    assert len(en_notes) == 5

    fa_by_slug = {n["slug"]: n for n in fa_notes}
    en_by_slug = {n["slug"]: n for n in en_notes}

    assert "overview" in fa_by_slug
    assert fa_by_slug["overview"]["book_slug"] == "foundations-to-topology"
    assert fa_by_slug["overview"]["title"] == "نقشهٔ راه دوره"
    assert fa_by_slug["overview"]["render_meta"]["lang"] == "fa"
    assert fa_by_slug["overview"]["render_meta"]["canonical_slug"] == "overview"
    assert fa_by_slug["overview"]["render_meta"]["peer_slug"] == "overview--en"
    assert fa_by_slug["overview"]["render_meta"]["slogan_fa"] == "شعار فارسی"
    assert fa_by_slug["overview"]["render_meta"]["slogan_en"] == "English slogan"
    assert fa_by_slug["overview"]["render_meta"]["uid"] == "MK-OV1"
    assert fa_by_slug["overview"]["render_meta"]["nav"]["is_entry"] is True
    assert fa_by_slug["overview"]["render_meta"]["nav"]["ranks"] == [-1]
    assert (
        fa_by_slug["overview"]["render_meta"]["nav"]["book_title"]
        == "از منطق و برهان تا توپولوژی متری"
    )

    assert fa_by_slug["theory-foundations-to-topology"]["chapter_slug"] == "ch00-foundations"
    assert fa_by_slug["theory-foundations-to-topology"]["render_meta"]["nav"]["ranks"] == [0]

    assert fa_by_slug["ch01-sentential-logic-handout"]["render_meta"]["nav"]["ranks"] == [1, 0]
    assert fa_by_slug["deductive-validity"]["render_meta"]["nav"]["ranks"] == [1, 1]
    assert fa_by_slug["ch01-cheatsheet"]["render_meta"]["nav"]["ranks"] == [1, 2]
    assert (
        fa_by_slug["deductive-validity"]["render_meta"]["nav"]["folder_titles"][
            "ch01-sentential-logic"
        ]
        == "فصل ۱ منطق گزاره‌ای"
    )

    assert "overview--en" in en_by_slug
    assert en_by_slug["overview--en"]["book_slug"] == "foundations-to-topology-en"
    assert en_by_slug["overview--en"]["title"] == "Course Overview"
    assert en_by_slug["overview--en"]["render_meta"]["lang"] == "en"
    assert en_by_slug["overview--en"]["render_meta"]["canonical_slug"] == "overview"
    assert en_by_slug["overview--en"]["render_meta"]["peer_slug"] == "overview"
    assert en_by_slug["overview--en"]["render_meta"]["nav"]["is_entry"] is True
    assert en_by_slug["overview--en"]["render_meta"]["nav"]["book_title"] == ""
    assert (
        en_by_slug["deductive-validity--en"]["render_meta"]["nav"]["folder_titles"][
            "ch01-sentential-logic"
        ]
        == "Ch 1: Sentential Logic"
    )

    # Explicit overrides: --slug-suffix "" and --no-bilingual-peer
    no_peer_notes = manage.scan_vault(
        en_root, "ftt", slug_suffix="", bilingual_peer=False
    )
    ov_plain = next(n for n in no_peer_notes if n["slug"] == "overview")
    assert ov_plain["render_meta"]["peer_slug"] == ""


def test_course_yaml_supports_groups_book_override_and_skip_in_pager(tmp_path):
    """Chapters support sub-groups, standalone book overrides, and embedded-proof flags."""
    from backend.app import manage

    root = tmp_path / "fa"
    root.mkdir()
    (root / "course.yaml").write_text(
        "schema_version: 2.0.0\n"
        "course_slug: foundations-to-topology\n"
        "title_fa: مبانی\n"
        'lang: "fa"\n'
        'overview: "overview"\n'
        "chapters:\n"
        "  - id: ch01-logic\n"
        "    title_fa: فصل ۱\n"
        "    atoms:\n"
        "      - intro\n"
        "  - id: ch08-rudin\n"
        "    book_slug: baby-rudin\n"
        '    book_title_fa: "اصول آنالیز ریاضی (والتر رودین)"\n'
        "    book_entry: rudin-overview\n"
        "    title_fa: فصل ۲ توپولوژی\n"
        "    handout: ch08-handout\n"
        "    groups:\n"
        "      - id: g1-compactness\n"
        '        title_fa: "۲.۳۱ تا ۲.۴۲ — فشردگی"\n'
        "        atoms:\n"
        "          - theorem-hb\n"
        "          - proof-hb\n",
        encoding="utf-8",
    )
    (root / "overview.md").write_text(
        "---\nuid: MK-OV1000\nslug: overview\nlang: fa\ntitle_fa: نقشه\n---\n",
        encoding="utf-8",
    )
    (root / "rudin-overview.md").write_text(
        "---\nuid: MK-ROV100\nslug: rudin-overview\nlang: fa\ntitle_fa: نقشه رودین\n---\n",
        encoding="utf-8",
    )
    ch1 = root / "ch01-logic"
    ch1.mkdir()
    (ch1 / "intro.md").write_text(
        "---\nuid: MK-IN1000\nslug: intro\nlang: fa\ntitle_fa: مقدمه\n---\n",
        encoding="utf-8",
    )
    ch8 = root / "ch08-rudin"
    ch8.mkdir()
    (ch8 / "ch08-handout.md").write_text(
        "---\nuid: MK-H80000\nslug: ch08-handout\nlang: fa\n"
        "kind: collection\ntitle_fa: درسنامه\n---\n",
        encoding="utf-8",
    )
    (ch8 / "theorem-hb.md").write_text(
        "---\nuid: MK-TH8000\nslug: theorem-hb\nlang: fa\nkind: assertion\ntitle_fa: قضیه\n---\n",
        encoding="utf-8",
    )
    (ch8 / "proof-hb.md").write_text(
        "---\nuid: MK-PR8000\nslug: proof-hb\nlang: fa\n"
        "kind: proof\ntitle_fa: برهان\nrel_proves:\n  - theorem-hb\n---\n",
        encoding="utf-8",
    )

    scanned = {n["slug"]: n for n in manage.scan_vault(root, "ftt")}
    assert scanned["intro"]["book_slug"] == "foundations-to-topology"
    assert scanned["rudin-overview"]["book_slug"] == "baby-rudin"
    assert scanned["rudin-overview"]["render_meta"]["nav"]["is_entry"] is True
    assert scanned["ch08-handout"]["book_slug"] == "baby-rudin"
    assert scanned["ch08-handout"]["render_meta"]["nav"]["ranks"] == [0, 0]

    thm = scanned["theorem-hb"]
    assert thm["book_slug"] == "baby-rudin"
    assert thm["relative_path"] == "baby-rudin/ch08-rudin/g1-compactness/theorem-hb.md"
    assert thm["render_meta"]["nav"]["ranks"] == [0, 1, 0]
    grp_titles = thm["render_meta"]["nav"]["folder_titles"]
    assert grp_titles["ch08-rudin/g1-compactness"] == "۲.۳۱ تا ۲.۴۲ — فشردگی"
    assert thm["render_meta"]["nav"]["skip_in_pager"] is False

    prf = scanned["proof-hb"]
    assert prf["render_meta"]["kind"] == "proof"
    assert prf["render_meta"]["nav"]["skip_in_pager"] is True


async def test_import_vault_update_relocates_note_by_slug_when_book_or_path_changes(
    tmp_path, monkeypatch, capsys
):
    """Moving a note to a new book_slug/relative_path keeps its row/id/slug with 0 conflicts."""
    import json

    manage = importlib.import_module("backend.app.manage")
    monkeypatch.setattr(manage, "__file__", str(tmp_path / "backend/app/manage.py"))
    (tmp_path / "frontend/src/lib").mkdir(parents=True)

    root = tmp_path / "fa"
    root.mkdir()
    (root / "course.yaml").write_text(
        "schema_version: 2.0.0\n"
        "course_slug: foundations-to-topology\n"
        "title_fa: مبانی\n"
        'lang: "fa"\n'
        "chapters:\n"
        "  - id: ch08-rudin\n"
        "    book_slug: baby-rudin\n"
        '    book_title_fa: "اصول آنالیز ریاضی (والتر رودین)"\n'
        "    title_fa: توپولوژی\n"
        "    groups:\n"
        "      - id: g1\n"
        "        title_fa: گروه اول\n"
        "        atoms:\n"
        "          - theorem-hb\n",
        encoding="utf-8",
    )
    ch8 = root / "ch08-rudin"
    ch8.mkdir()
    raw = "---\nuid: MK-TH8000\nslug: theorem-hb\nlang: fa\ntitle_fa: قضیه\n---\n"
    (ch8 / "theorem-hb.md").write_text(raw, encoding="utf-8")

    fixed_id = uuid4()
    existing = SimpleNamespace(
        id=fixed_id,
        slug="theorem-hb",
        title="قضیه",
        book_slug="foundations-to-topology",
        chapter_slug="ch08-rudin",
        relative_path="foundations-to-topology/ch08-rudin/theorem-hb.md",
        current_content=raw,
        current_hash=sha256(raw.encode()).hexdigest(),
        render_meta={},
        updated_at=None,
    )

    class FakeRelocDB:
        def __init__(self):
            self.calls = 0

        async def scalar(self, query):
            self.calls += 1
            # First lookup by relative_path misses; second lookup by slug finds existing row.
            return None if self.calls == 1 else existing

        async def commit(self):
            pass

    async def fake_session():
        yield FakeRelocDB()

    monkeypatch.setattr(manage, "get_session", fake_session)
    await manage.run(
        Namespace(
            command="import-vault",
            path=str(root),
            prefix="ftt",
            book="",
            update=True,
        )
    )
    payload = json.loads(capsys.readouterr().out)
    assert payload["conflicts"] == 0
    assert payload["updated"] == 1
    assert existing.id == fixed_id
    assert existing.book_slug == "baby-rudin"
    assert existing.relative_path == "baby-rudin/ch08-rudin/g1/theorem-hb.md"



