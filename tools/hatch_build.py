"""Compiles src/benchysdf/_core.cpp while the wheel (or editable install) is being built."""

import os
import subprocess
import sys
from pathlib import Path
from typing import Any

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class NativeCoreHook(BuildHookInterface):
    def initialize(self, version: str, build_data: dict[str, Any]) -> None:  # noqa: ARG002 the hook's signature
        if sys.platform == "win32":
            raise RuntimeError("benchysdf needs a POSIX C++ compiler; on Windows use WSL.")
        package = Path(self.root, "src", "benchysdf")
        out = package / "_core.so"
        tmp = out.with_suffix(f".{os.getpid()}.tmp")
        flags = ["-std=c++17", "-O3", "-ffp-contract=off", "-shared", "-fPIC", "-pthread"]
        subprocess.run([os.environ.get("CXX", "c++"), *flags, str(package / "_core.cpp"), "-o", str(tmp)], check=True)
        tmp.replace(out)  # never overwrite a library another process has mapped
        build_data["pure_python"] = False
        build_data["artifacts"].append("src/benchysdf/_core.so")
        # ctypes only: any Python 3 works, but the library is specific to this platform.
        from packaging.tags import platform_tags

        build_data["tag"] = f"py3-none-{next(iter(platform_tags()))}"
