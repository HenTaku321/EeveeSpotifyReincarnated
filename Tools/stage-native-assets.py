#!/usr/bin/env python3
import shutil, sys, time
from pathlib import Path
source = Path(__file__).resolve().parents[1] / 'layout/Library/Application Support/EeveeSpotify.bundle'
target = Path(sys.argv[1])
for name in ['ShareEditor', 'TimelineEditor', 'ClassicalCore']:
    dest = target / name
    if dest.exists():
        trash = Path.home() / '.local/share/Trash/files'; trash.mkdir(parents=True, exist_ok=True)
        shutil.move(str(dest), str(trash / (name + '.' + str(time.time_ns()))))
    shutil.copytree(source / name, dest)
