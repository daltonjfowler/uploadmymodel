"""G-code for the XYZprinting da Vinci 2.0A Duo (Evan's, 2026-12-06; built blind as a 1.0A, label read
2026-12-07; not yet printed).

XYZ's firmware is not Marlin. Two things every working da Vinci file has, from miniMover
(github.com/reality-boy/miniMover, MIT, xyzv3.cpp processGCode) and the people who printed Cura files
on a da Vinci 1.0 (rickcarlino.com 2021, github.com/jasongao/DaVinci1.0 2014):

- XYZ's own header lines, first in the file ("must come first or printer will fail", miniMover).
  machine = daVinciF20 is the file model number of the 2.0 Duo and 2.0A Duo (miniMover's printer list,
  fileNum; the 1.0 / 1.0A / 1.0 AiO are daVinciF10).
- No G0: the firmware does not know it, and travel moves then go wrong (layers pile up). Every G0
  becomes G1; a G1 without E is a travel move to it.

The page turns this G-code into a .3w file when it is sent over USB (web/src/xyz3w.js)."""
import re

MACHINE = "daVinciF20"
# The lines XYZ's header carries; any already at the top of the file go (miniMover drops them too).
HEADER_KEYS = (b"filename", b"print_time", b"machine", b"facets", b"total_layers", b"version", b"total_filament")
G0 = re.compile(rb"^G0\b", re.M)


def header(print_time_s, facets, layers, filament_mm):
    return (f"; filename = temp.3w\n"
            f"; print_time = {int(print_time_s)}\n"
            f"; machine = {MACHINE}\n"
            f"; facets = {int(facets)}\n"
            f"; total_layers = {int(layers)}\n"
            f"; version = 18020109\n"
            f"; total_filament = {filament_mm:.2f}\n").encode()


def prepare(gcode, print_time_s, facets, layers, filament_mm):
    """The slicer's G-code as the da Vinci takes it: XYZ's header first, G0 turned into G1."""
    lines = gcode.split(b"\n")
    top = 0
    while top < len(lines) and lines[top].lstrip().startswith(b";"):
        top += 1
    kept = [line for line in lines[:top] if not any(k in line for k in HEADER_KEYS)]
    body = G0.sub(b"G1", b"\n".join(kept + lines[top:]))
    return header(print_time_s, facets, layers, filament_mm) + body
