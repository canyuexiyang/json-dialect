"""不依赖工作树的 dist/，用微型构建目录验证归档对缺件、混入文件和版本不一致的处理。"""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import json

from tools.package_release import archive, inventory, verify


class Packaging(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dist = self.root / "dist"
        (self.root / "icons").mkdir()
        (self.dist / "icons").mkdir(parents=True)
        (self.dist / "assets").mkdir()
        icons = {str(n): f"icons/icon{n}.png" for n in (16, 48, 128)}
        package = {"version": "1.2.3"}
        manifest = dict(package, icons=icons, side_panel={"default_path": "panel.html"},
                        background={"service_worker": "background.js"})
        (self.root / "package.json").write_text(json.dumps(package), encoding="utf-8")
        (self.root / "package-lock.json").write_text(json.dumps(dict(package, packages={"": package})), encoding="utf-8")
        for base in (self.root, self.dist):
            for entry in [*icons.values(), "LICENSE", "THIRD-PARTY-NOTICES.md"]:
                (base / entry).write_bytes(entry.encode("ascii"))
            (base / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        for file, data in {
            "app.html": '<script src="/assets/app-AB.js"></script>',
            "panel.html": '<link href="/assets/app-X.css">',
            "background.js": "void 0",
            "assets/app-AB.js": 'import "./common-Y.js";new URL("/assets/batch.worker-Z.js", import.meta.url)',
            "assets/common-Y.js": "void 0", "assets/batch.worker-Z.js": "void 0",
            "assets/app-X.css": "url(/assets/font-D.woff2)", "assets/font-D.woff2": "font",
        }.items():
            (self.dist / file).write_bytes(data.encode("ascii"))

    def test_archive(self):
        version, files = inventory(self.root)
        self.assertEqual(version, "1.2.3")
        payload = archive(files)
        verify(payload, files)
        self.assertEqual(payload, archive(dict(reversed(list(files.items())))))
        with self.assertRaisesRegex(ValueError, "解压内容"):
            verify(payload, dict(files, LICENSE=b"changed"))
        with self.assertRaisesRegex(ValueError, "归档路径"):
            verify(archive({**files, "../app.html": b"extra"}), files)

    def test_missing_assets(self):
        for name in ["app.html", "background.js", "assets/batch.worker-Z.js", "assets/common-Y.js",
                     "assets/font-D.woff2", "icons/icon16.png", "THIRD-PARTY-NOTICES.md"]:
            with self.subTest(name=name):
                path = self.dist / name
                old = path.read_bytes()
                path.unlink()
                with self.assertRaisesRegex(ValueError, "缺失"):
                    inventory(self.root)
                path.write_bytes(old)

    def test_unrelated_files(self):
        for name in ["assets/lost.js", "assets/app.js.map", "README.md", ".env"]:
            with self.subTest(name=name):
                path = self.dist / name
                path.write_bytes(b"other")
                with self.assertRaisesRegex(ValueError, "未引用|不应分发"):
                    inventory(self.root)
                path.unlink()

    def test_icon_sizes(self):
        path = self.root / "manifest.json"
        manifest = json.loads(path.read_text(encoding="utf-8"))
        icons = manifest["icons"]
        icons["16"], icons["48"] = icons["48"], icons["16"]
        for root in (self.root, self.dist):
            (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "图标尺寸"):
            inventory(self.root)

    def test_version(self):
        (self.root / "package.json").write_text('{"version":"1.2.4"}', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "版本"):
            inventory(self.root)
