#!/bin/sh
# Starts CuraEngine 5.12.0 (Elegoo Neptune 3 Pro). The AppImage's binary asks for a RELATIVE loader
# (lib64/ld-linux-x86-64.so.2), which only works from inside the AppImage, so run it through the
# system loader, with its own folder first for its libraries (this also wins over LD_LIBRARY_PATH,
# which points at the 4.13.2 engine's folder). The binary itself is unchanged.
exec /lib64/ld-linux-x86-64.so.2 --library-path /opt/curaengine512 /opt/curaengine512/CuraEngine "$@"
