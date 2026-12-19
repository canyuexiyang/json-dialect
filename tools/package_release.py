"""生成可复核的 MV3 安装包。只用 Python 标准库，归档根目录直接放 manifest.json。"""

import argparse
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
FIXED = {"manifest.json", "LICENSE", "THIRD-PARTY-NOTICES.md"}
ASSET = re.compile(r"assets/[A-Za-z0-9_.-]+\.(?:js|css|woff2)")
REFERENCE = re.compile(rb"(?:/assets/|\./)([a-zA-Z0-9_.-]+\.(?:js|css|woff2))(?=[\"')])")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def inventory(root):
    """从两个 HTML 入口和后台脚本追踪构建引用。拒绝遗留分块、源码映射、链接或额外文件。"""
    dist = root / "dist"
    require(dist.is_dir() and not dist.is_symlink(), "请先构建本地 dist/ 目录")
    manifest = read_json(root / "manifest.json")
    version = manifest["version"]
    package, lock = read_json(root / "package.json"), read_json(root / "package-lock.json")
    require(re.fullmatch(r"\d+\.\d+\.\d+", version) and
            version == package["version"] == lock["version"] == lock["packages"][""]["version"],
            "清单、package.json 和锁文件的版本须一致")
    expected = {size: f"icons/icon{size}.png" for size in ("16", "48", "128")}
    require(manifest["icons"] == expected, "扩展图标尺寸与文件声明不匹配")
    icons = set(expected.values())
    pages = {"app.html", manifest["side_panel"]["default_path"], manifest["background"]["service_worker"]}
    require(pages == {"app.html", "panel.html", "background.js"}, "扩展入口与构建约定不一致")
    files = {}
    for path in sorted(dist.rglob("*")):
        name = path.relative_to(dist).as_posix()
        require(not path.is_symlink(), f"产物中不允许符号链接 {name}")
        if path.is_dir():
            require(name in {"assets", "icons"}, f"发现无关目录 {name}")
            continue
        require(path.is_file() and (name in FIXED | icons | pages or ASSET.fullmatch(name)),
                f"发现不应分发的文件 {name}")
        files[name] = path.read_bytes()
        require(files[name], f"文件为空 {name}")
    for name in sorted(FIXED | icons):
        require(files.get(name) == (root / name).read_bytes(), f"产物与仓库文件不一致或缺失 {name}")
    pending = set(pages)
    seen = set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        require(name in files, f"缺失入口或构建依赖 {name}")
        seen.add(name)
        if not name.endswith(".woff2"):
            pending.update("assets/" + value.decode("ascii") for value in REFERENCE.findall(files[name]))
    unused = files.keys() - seen - FIXED - icons
    require(not unused, "发现未引用的分块 " + ", ".join(sorted(unused)))
    return version, files


def archive(files):
    """固定文件顺序、时间、权限和压缩设置。同一构建和 Python/zlib 环境产生相同字节。"""
    buffer = BytesIO()
    with ZipFile(buffer, "w") as z:
        for name in sorted(files):
            entry = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            z.writestr(entry, files[name], compress_type=ZIP_DEFLATED, compresslevel=9)
    return buffer.getvalue()


def verify(payload, files):
    with ZipFile(BytesIO(payload)) as z:
        require(z.namelist() == sorted(files), "归档路径、顺序或文件数量与构建产物不一致")
        require(z.testzip() is None, "归档 CRC 校验失败")
        for name, content in files.items():
            require(z.read(name) == content, f"解压内容与构建文件不一致 {name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="仅在内存中组包并验证，不写入文件")
    args = parser.parse_args()
    version, files = inventory(ROOT)
    payload = archive(files)
    require(archive(dict(reversed(list(files.items())))) == payload, "重复组包内容不一致")
    verify(payload, files)
    name = f"json-dialect-dist-v{version}.zip"
    checksum = f"{sha256(payload).hexdigest()}  {name}\n"
    if not args.check:
        dest = ROOT / ".tmp" / "release" / f"v{version}"
        dest.mkdir(parents=True, exist_ok=True)
        (dest / name).write_bytes(payload)
        (dest / "SHA256SUMS.txt").write_bytes(checksum.encode("ascii"))
        written = (dest / name).read_bytes()
        require(written == payload, "写入安装包后复读不一致")
        verify(written, files)
        print(f"交付目录 {dest.relative_to(ROOT)}")
    print(f"归档校验通过，{len(files)} 个文件与 dist/ 逐字节一致，共 {len(payload):,} 字节")
    print(checksum, end="")


if __name__ == "__main__":
    try:
        main()
    except (KeyError, TypeError, ValueError, OSError) as exc:
        sys.exit(f"打包失败 · {exc}")
