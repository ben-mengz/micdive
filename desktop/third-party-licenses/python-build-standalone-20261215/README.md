# CPython 3.12.16 standalone distribution notices

These are exact, unmodified native component licence texts from the full archives corresponding to the Python 3.12.16 install-only distributions used by `desktop/scripts/prepare-python.mjs` (release `20261215`). The `install_only_stripped` archive does not include the full archive’s separate `python/licenses` directory. This supplement does not replace the licence files already present in the install-only archive or in separately installed wheels.

Upstream release: https://github.com/astral-sh/python-build-standalone/releases/tag/20261215 (commit `e71e6429170678ded6b7c5033cb9a71254df6260`). Full archives and SHA-256:

- `cpython-3.12.16+20261215-aarch64-apple-darwin-pgo+lto-full.tar.zst`: `048c169011966390a1532ff083434b22a8e2fbbf8d70d8a315f4ed1b65152ba2`.
- `cpython-3.12.16+20261215-x86_64-pc-windows-msvc-pgo-full.tar.zst`: `87475d9bc1e8ede9fb01ccca6682302bc57ef2a8ea8e63cc489303a36b8f0e58`.

The upstream archives contain `python/PYTHON.json`. The list below covers each archive’s `license_path` and all extension variant `license_paths`, plus the exact Windows archive zlib, expat and mpdecimal texts for the corresponding present `zlib`, `pyexpat` and `_decimal` modules (these do not carry explicit licence paths in the Windows build metadata). We retain these notices even if a component is removed by post-build trimming. Texts are separately retained in `mac-arm64/` and `windows-x64/`, including their original line endings, so each copy is byte-for-byte identical to its corresponding upstream archive. macOS `_ctypes` links libffi statically; Windows `_ctypes` links the separately bundled `libffi-8.dll`.

| Upstream file | macOS extension(s) | Windows extension(s) |
|---|---|---|
| `LICENSE.bzip2.txt` | _bz2 | _bz2 |
| `LICENSE.cpython.txt` | CPython core | CPython core |
| `LICENSE.expat.txt` | pyexpat | pyexpat (supplemental) |
| `LICENSE.libedit.txt` | readline |  |
| `LICENSE.libffi.txt` | _ctypes | _ctypes |
| `LICENSE.liblzma.txt` | _lzma | _lzma |
| `LICENSE.libuuid.txt` | _uuid | _uuid |
| `LICENSE.mpdecimal.txt` | _decimal | _decimal (supplemental) |
| `LICENSE.ncurses.txt` | _curses, _curses_panel |  |
| `LICENSE.openssl-3.txt` | _hashlib, _ssl | _hashlib, _ssl |
| `LICENSE.sqlite.txt` | _sqlite3 | _sqlite3 |
| `LICENSE.tcl.txt` | _tkinter | _tkinter |
| `LICENSE.tix.txt` |  | _tkinter |
| `LICENSE.zlib-ng.txt` | _sqlite3, _tkinter, binascii, zlib |  |
| `LICENSE.zlib.txt` | _sqlite3, _tkinter, binascii, zlib | zlib (supplemental) |

When updating the Python release or supported platforms, regenerate this list from the matching upstream full build metadata and recheck the component licences.
