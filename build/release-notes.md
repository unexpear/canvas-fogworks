Canvas Fogworks @VERSION@ is available for x86-64 Windows and Linux. Choose one download. All builds are unsigned.

| Platform | Installation |
| --- | --- |
| Windows | Run `Canvas-Fogworks-Setup-@VERSION@.exe` and choose an installation folder. |
| Ubuntu 24.04 and 26.04 | `sudo apt install ./canvas-fogworks_@VERSION@_amd64.deb` |
| Arch Linux | `sudo pacman -U ./canvas-fogworks-@VERSION@-1-x86_64.pkg.tar.zst` |
| Bazzite and other Linux desktops | Extract `Canvas-Fogworks-@VERSION@-x86_64.tar.zst` and run **Canvas Fogworks** inside the folder. This works without installation or FUSE. |
| Linux AppImage | Make `Canvas-Fogworks-@VERSION@-x86_64.AppImage` executable and run it. If FUSE is unavailable, add `--appimage-extract-and-run`. |

Run the Linux commands from the download directory. The Ubuntu package includes an app-specific AppArmor profile for Chromium’s sandbox.

To check a download, compare its SHA-256 hash with the matching entry in `SHA256SUMS`. Use `Get-FileHash` in PowerShell or `sha256sum` on Linux.
