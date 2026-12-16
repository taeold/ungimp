# Minimal ARM64 GIMP 2.10 desktop image for browser execution via unoci + unkernel.
# - Split apk installs so every compressed layer stays well under unoci.dev's 150 MiB cap
# - Xorg (modesetting/fbdev, GLX disabled so libLLVM/mesa is never streamed on boot)
# - Pre-baked fontconfig cache + pluginrc + single-window sessionrc at (0,0)
# - Legacy PNG icon theme (avoids slow SVG rasterization through librsvg on boot)
FROM --platform=linux/arm64 alpine:3.21

ENV DISPLAY=:0 \
    HOME=/root \
    XDG_RUNTIME_DIR=/tmp \
    XDG_CONFIG_HOME=/root/.config \
    XDG_CACHE_HOME=/root/.cache \
    GIMP2_DIRECTORY=/root/.config/GIMP/2.10 \
    NO_AT_BRIDGE=1 \
    GTK_MODULES=""

# Layer 1: X11, Openbox, fonts, GTK2, D-Bus
RUN apk add --no-cache \
      xorg-server \
      xf86-video-fbdev \
      xf86-input-evdev \
      xkeyboard-config \
      xkbcomp \
      xsetroot \
      xdotool \
      openbox \
      gtk+2.0 \
      gtk-murrine-engine \
      hicolor-icon-theme \
      fontconfig \
      font-dejavu \
      dbus-x11 \
      shared-mime-info \
      procps \
    && fc-cache -f \
    && mkdir -p /root/.config/GIMP/2.10 /root/.config/openbox /etc/X11 /work /tmp/.X11-unix \
    && chmod 1777 /tmp/.X11-unix

# Layer 2: GIMP 2.10 + aggressive trim of unused plugins/docs/icons/video codecs in the SAME layer
RUN apk add --no-cache gimp \
    && gdk-pixbuf-query-loaders --update-cache \
    && rm -rf \
      /usr/share/doc \
      /usr/share/man \
      /usr/share/gtk-doc \
      /usr/share/info \
      /usr/share/gimp/2.0/tips \
      /usr/share/gimp/2.0/images/gimp-splash.png \
      /usr/share/gimp/2.0/icons/Symbolic* \
      /usr/share/gimp/2.0/icons/Color/scalable \
      /usr/lib/gegl-0.4/ff-load.so \
      /usr/lib/gegl-0.4/ff-save.so \
      /usr/lib/gegl-0.4/exr-load.so \
      /usr/lib/gegl-0.4/exr-save.so \
      /usr/lib/gegl-0.4/pdf-load.so \
      /usr/lib/gimp/2.0/plug-ins/print \
      /usr/lib/gimp/2.0/plug-ins/screenshot \
      /usr/lib/gimp/2.0/plug-ins/help* \
      /usr/lib/gimp/2.0/plug-ins/web-browser \
      /usr/lib/gimp/2.0/plug-ins/web-page \
      /usr/lib/gimp/2.0/plug-ins/mail \
      /usr/lib/gimp/2.0/plug-ins/file-ps \
      /usr/lib/gimp/2.0/plug-ins/file-pdf* \
      /usr/lib/gimp/2.0/plug-ins/file-heif \
      /usr/lib/gimp/2.0/plug-ins/file-mng \
      /usr/lib/gimp/2.0/plug-ins/file-gih \
      /usr/lib/gimp/2.0/plug-ins/file-psp \
      /usr/lib/gimp/2.0/plug-ins/file-fli \
      /usr/lib/gimp/2.0/plug-ins/file-cel \
      /usr/lib/gimp/2.0/plug-ins/file-fits \
      /usr/lib/gimp/2.0/plug-ins/file-dicom \
      /usr/lib/gimp/2.0/plug-ins/file-sgi \
      /usr/lib/gimp/2.0/plug-ins/file-sunras \
      /usr/lib/gimp/2.0/plug-ins/file-xwd \
      /usr/lib/gimp/2.0/plug-ins/file-xbm \
      /usr/lib/gimp/2.0/plug-ins/file-xpm \
      /usr/lib/gimp/2.0/plug-ins/file-pcx \
      /usr/lib/gimp/2.0/plug-ins/file-raw* \
      /usr/lib/gimp/2.0/plug-ins/file-jp2* \
      /usr/lib/gimp/2.0/plug-ins/file-openexr \
      /usr/lib/gimp/2.0/plug-ins/file-aa \
      /usr/lib/gimp/2.0/plug-ins/file-csource \
      /usr/lib/gimp/2.0/plug-ins/file-html-table \
      /usr/lib/gimp/2.0/plug-ins/file-header \
      /usr/lib/gimp/2.0/plug-ins/file-desktop-link \
      /usr/lib/gimp/2.0/plug-ins/file-compressor \
      /usr/lib/gimp/2.0/plug-ins/file-faxg3 \
      /usr/lib/gimp/2.0/plug-ins/file-gbr \
      /usr/lib/gimp/2.0/plug-ins/file-pat \
      /usr/lib/gimp/2.0/plug-ins/file-pix \
      /usr/lib/gimp/2.0/plug-ins/file-pnm \
      /usr/lib/gimp/2.0/plug-ins/file-tga \
      /usr/lib/gimp/2.0/plug-ins/gfig \
      /usr/lib/gimp/2.0/plug-ins/gimpressionist \
      /usr/lib/gimp/2.0/plug-ins/fractal-explorer \
      /usr/lib/gimp/2.0/plug-ins/ifs-compose \
      /usr/lib/gimp/2.0/plug-ins/flame \
      /usr/lib/gimp/2.0/plug-ins/cml-explorer \
      /usr/lib/gimp/2.0/plug-ins/sphere-designer \
      /usr/lib/gimp/2.0/plug-ins/lighting \
      /usr/lib/gimp/2.0/plug-ins/map-object \
      /usr/lib/gimp/2.0/plug-ins/animation-* \
      /usr/lib/gimp/2.0/plug-ins/imagemap \
      /usr/lib/gimp/2.0/plug-ins/van-gogh-lic \
      /usr/lib/gimp/2.0/plug-ins/sample-colorize \
      /usr/lib/gimp/2.0/plug-ins/unit-editor \
      /usr/lib/gimp/2.0/plug-ins/metadata-* \
      /usr/lib/gimp/2.0/plug-ins/goat-exercise \
      /usr/lib/gimp/2.0/plug-ins/python-console \
      /usr/lib/gimp/2.0/plug-ins/spyro-plus \
      /usr/lib/gimp/2.0/plug-ins/palette-*

# Pre-configure GIMP 2.10: Dark theme, crisp raster PNG Legacy icons, single-window mode
RUN cat <<'EOF' > /root/.config/GIMP/2.10/gimprc
(single-window-mode yes)
(show-tips no)
(check-updates no)
(use-opencl no)
(num-processors 1)
(tile-cache-size 128m)
(undo-size 64m)
(undo-levels 20)
(theme "Dark")
(icon-theme "Legacy")
(default-image
    (width 960)
    (height 600)
    (unit pixels)
    (xresolution 72)
    (yresolution 72)
    (resolution-unit inches)
    (precision u8-gamma)
    (color-managed no)
    (base-type rgb)
    (fill-type white-fill))
(monitor-xresolution 96)
(monitor-yresolution 96)
(monitor-resolution-from-windowing-system no)
(save-session-info no)
(save-device-status no)
(save-tool-options no)
(save-document-history no)
(confirm-on-close no)
EOF

# Patch Openbox's real default rc.xml so normal GIMP windows always fill (0,0) 100% borderless
RUN cp /etc/xdg/openbox/rc.xml /root/.config/openbox/rc.xml \
    && awk '
      /<\/applications>/ {
        print "  <application type=\"normal\">"
        print "    <decor>no</decor>"
        print "    <position force=\"yes\"><x>0</x><y>0</y></position>"
        print "    <size><width>100%</width><height>100%</height></size>"
        print "    <maximized>yes</maximized>"
        print "    <focus>yes</focus>"
        print "  </application>"
      }
      { print }
    ' /etc/xdg/openbox/rc.xml > /root/.config/openbox/rc.xml.tmp \
    && mv /root/.config/openbox/rc.xml.tmp /root/.config/openbox/rc.xml

# Pre-bake pluginrc + starter 960x600 canvas PNG on native arm64
RUN gimp-console-2.10 -b '(let* ((img (car (gimp-image-new 960 600 RGB))) (layer (car (gimp-layer-new img 960 600 RGB-IMAGE "Background" 100 LAYER-MODE-NORMAL)))) (gimp-image-insert-layer img layer 0 0) (gimp-context-set-background (list 248 248 246)) (gimp-drawable-fill layer FILL-BACKGROUND) (file-png-save-defaults RUN-NONINTERACTIVE img layer "/work/canvas.png" "/work/canvas.png") (gimp-quit 0))' \
    && echo "Plugin count: $(grep -c plug-in-def /root/.config/GIMP/2.10/pluginrc)"

# Launcher: starts Xorg (GLX disabled -> skips libLLVM) + Openbox + D-Bus + GIMP
RUN cat <<'EOF' > /usr/local/bin/gimp-run
#!/bin/sh
set -e
export DISPLAY=:0
export HOME=/root
export XDG_RUNTIME_DIR=/tmp
export XDG_CONFIG_HOME=/root/.config
export XDG_CACHE_HOME=/root/.cache
export GIMP2_DIRECTORY=/root/.config/GIMP/2.10
export NO_AT_BRIDGE=1
export GTK_MODULES=""

mkdir -p /tmp/.X11-unix /work
chmod 1777 /tmp/.X11-unix

KBD_DEV="/dev/input/event0"
PTR_DEV="/dev/input/event2"
for d in /sys/class/input/event*; do
  [ -f "$d/device/name" ] || continue
  name=$(cat "$d/device/name" 2>/dev/null || true)
  dev="/dev/input/$(basename "$d")"
  case "$name" in
    *[Kk]eyboard*|*[Kk]bd*) KBD_DEV="$dev" ;;
    *[Tt]ablet*) PTR_DEV="$dev" ;;
  esac
done

if [ -e /dev/dri/card0 ]; then
  DEV_SECTION='Section "Device"
    Identifier "GPU0"
    Driver "modesetting"
    Option "kmsdev" "/dev/dri/card0"
    Option "AccelMethod" "none"
    Option "ShadowFB" "true"
EndSection'
else
  DEV_SECTION='Section "Device"
    Identifier "GPU0"
    Driver "fbdev"
    Option "fbdev" "/dev/fb0"
    Option "ShadowFB" "true"
EndSection'
fi

cat <<XEOF > /tmp/xorg.conf
Section "Module"
    Disable "glx"
    Disable "glamoregl"
    Disable "dri"
    Disable "dri2"
    Disable "dri3"
EndSection

Section "ServerFlags"
    Option "AutoAddDevices" "false"
    Option "AutoEnableDevices" "false"
    Option "AutoAddGPU" "false"
    Option "DontVTSwitch" "true"
    Option "BlankTime" "0"
    Option "StandbyTime" "0"
    Option "SuspendTime" "0"
    Option "OffTime" "0"
EndSection

$DEV_SECTION

Section "Screen"
    Identifier "Screen0"
    Device "GPU0"
    DefaultDepth 24
    SubSection "Display"
        Depth 24
    EndSubSection
EndSection

Section "InputDevice"
    Identifier "Kbd0"
    Driver "evdev"
    Option "Device" "$KBD_DEV"
    Option "XkbRules" "evdev"
    Option "XkbModel" "pc105"
    Option "XkbLayout" "us"
EndSection

Section "InputDevice"
    Identifier "Ptr0"
    Driver "evdev"
    Option "Device" "$PTR_DEV"
EndSection

Section "ServerLayout"
    Identifier "Layout0"
    Screen "Screen0"
    InputDevice "Kbd0" "CoreKeyboard"
    InputDevice "Ptr0" "CorePointer"
EndSection
XEOF

if [ ! -S /tmp/.X11-unix/X0 ]; then
  Xorg :0 -config /tmp/xorg.conf -configdir /nonexistent -noreset -nolisten tcp -sharevts -novtswitch -logfile /tmp/Xorg.log >/tmp/Xorg.out 2>&1 &
  i=0
  while [ ! -S /tmp/.X11-unix/X0 ] && [ "$i" -lt 200 ]; do
    sleep 0.1
    i=$((i + 1))
  done
  if [ ! -S /tmp/.X11-unix/X0 ]; then
    echo "Xorg failed to start:" >&2
    cat /tmp/Xorg.log >&2 || true
    cat /tmp/Xorg.out >&2 || true
    exit 1
  fi
fi

xsetroot -solid "#2b2b2b" 2>/dev/null || true

if ! pgrep -x openbox >/dev/null 2>&1; then
  openbox --config-file /root/.config/openbox/rc.xml >/tmp/openbox.log 2>&1 &
  sleep 0.4
fi

if [ ! -S /tmp/dbus-session ]; then
  dbus-daemon --session --address=unix:path=/tmp/dbus-session --nofork >/tmp/dbus.log 2>&1 &
  i=0
  while [ ! -S /tmp/dbus-session ] && [ "$i" -lt 50 ]; do
    sleep 0.05
    i=$((i + 1))
  done
fi
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session

# Background helper: guarantee the main GIMP window snaps to 0,0 full-screen once mapped
(
  i=0
  while [ "$i" -lt 200 ]; do
    wid=$(xdotool search --onlyvisible --role "gimp-image-window" 2>/dev/null | head -n 1 || true)
    if [ -n "$wid" ]; then
      xdotool windowmove --sync "$wid" 0 0 2>/dev/null || true
      xdotool windowsize --sync "$wid" 100% 100% 2>/dev/null || true
      xdotool windowactivate "$wid" 2>/dev/null || true
      break
    fi
    sleep 0.25
    i=$((i + 1))
  done
) &

echo "[gimp-run] display=$DISPLAY kbd=$KBD_DEV ptr=$PTR_DEV openbox=$(pgrep -x openbox || echo NONE)"

if [ "$#" -gt 0 ]; then
  exec gimp-2.10 --no-splash "$@"
else
  exec gimp-2.10 --no-splash /work/canvas.png
fi
EOF
RUN cat <<'EOF' > /usr/local/bin/gimp-open
#!/bin/sh
export DISPLAY=:0
export HOME=/root
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session
export XDG_RUNTIME_DIR=/tmp
exec gimp-2.10 --no-splash "$@"
EOF
RUN chmod +x /usr/local/bin/gimp-run /usr/local/bin/gimp-open

WORKDIR /work
CMD ["gimp-run"]
