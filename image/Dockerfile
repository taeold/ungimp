# Minimal ARM64 GIMP 2.10 desktop image for browser execution via unoci + unkernel.
# - Alpine 3.21 + GIMP 2.10.38 (GTK2, lean & snappy on CPU/WASM)
# - Xorg (modesetting / fbdev) + evdev input + openbox (borderless maximized main window)
# - Pre-baked fontconfig cache + pluginrc at build time so startup skips plugin scanning
FROM --platform=linux/arm64 alpine:3.21

ENV DISPLAY=:0 \
    HOME=/root \
    XDG_RUNTIME_DIR=/tmp \
    XDG_CONFIG_HOME=/root/.config \
    XDG_CACHE_HOME=/root/.cache \
    GIMP2_DIRECTORY=/root/.config/GIMP/2.10 \
    NO_AT_BRIDGE=1 \
    GTK_MODULES="" \
    LIBGL_ALWAYS_SOFTWARE=1

RUN apk add --no-cache \
      gimp \
      xorg-server \
      xf86-video-fbdev \
      xf86-input-evdev \
      xkeyboard-config \
      xkbcomp \
      xsetroot \
      openbox \
      librsvg \
      gtk-murrine-engine \
      adwaita-icon-theme \
      hicolor-icon-theme \
      fontconfig \
      font-dejavu \
      dbus-x11 \
      shared-mime-info \
      procps \
    && gdk-pixbuf-query-loaders --update-cache \
    && fc-cache -f \
    && mkdir -p /root/.config/GIMP/2.10 /root/.config/openbox /etc/X11 /work /tmp/.X11-unix \
    && chmod 1777 /tmp/.X11-unix

# Trim heavy unused docs/manpages/locales (keep en only) and exotic rarely-used GIMP files
RUN rm -rf \
      /usr/share/doc \
      /usr/share/man \
      /usr/share/gtk-doc \
      /usr/share/info \
      /usr/share/gimp/2.0/tips \
      /usr/share/gimp/2.0/images/gimp-splash.png \
    && find /usr/share/locale -mindepth 1 -maxdepth 1 ! -name 'en*' -exec rm -rf {} + \
    && find /usr/share/icons/Adwaita -mindepth 1 -maxdepth 1 \( -name '512*' -o -name '256*' -o -name '96*' -o -name '64*' -o -name 'cursors' \) -exec rm -rf {} + 2>/dev/null || true

# Pre-configure GIMP 2.10 for instant, clean single-window dark studio editing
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
(icon-theme "Color")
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

# Openbox config: maximize main GIMP window borderless, keep dialogs framed
RUN cat <<'EOF' > /root/.config/openbox/rc.xml
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <resistance><strength>10</strength><screen_edge_strength>20</screen_edge_strength></resistance>
  <focus><focusNew>yes</focusNew><followMouse>no</followMouse></focus>
  <placement><policy>Smart</policy><center>yes</center></placement>
  <theme>
    <name>Clearlooks</name>
    <titleLayout>NLC</titleLayout>
    <keepBorder>yes</keepBorder>
    <animateIconify>no</animateIconify>
    <font place="ActiveWindow"><name>DejaVu Sans</name><size>9</size><weight>Bold</weight><slant>Normal</slant></font>
    <font place="InactiveWindow"><name>DejaVu Sans</name><size>9</size><weight>Bold</weight><slant>Normal</slant></font>
  </theme>
  <desktops><number>1</number><firstdesk>1</firstdesk><popupTime>0</popupTime></desktops>
  <resize><drawContents>no</drawContents><popupShow>Never</popupShow></resize>
  <applications>
    <application class="Gimp*" type="normal">
      <decor>no</decor>
      <maximized>yes</maximized>
      <focus>yes</focus>
    </application>
  </applications>
</openbox_config>
EOF

# Strip a few ultra-slow/broken-in-browser plugins (printing, screenshot, help browser, postscript)
RUN rm -rf \
      /usr/lib/gimp/2.0/plug-ins/print \
      /usr/lib/gimp/2.0/plug-ins/screenshot \
      /usr/lib/gimp/2.0/plug-ins/help \
      /usr/lib/gimp/2.0/plug-ins/help-browser \
      /usr/lib/gimp/2.0/plug-ins/web-browser \
      /usr/lib/gimp/2.0/plug-ins/web-page \
      /usr/lib/gimp/2.0/plug-ins/mail \
      /usr/lib/gimp/2.0/plug-ins/file-ps \
      /usr/lib/gimp/2.0/plug-ins/file-pdf-load \
      /usr/lib/gimp/2.0/plug-ins/file-pdf-save \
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
      /usr/lib/gimp/2.0/plug-ins/file-compressor \
      /usr/lib/gimp/2.0/plug-ins/file-pdf-save2 \
      /usr/lib/gimp/2.0/plug-ins/gfig \
      /usr/lib/gimp/2.0/plug-ins/gimpressionist \
      /usr/lib/gimp/2.0/plug-ins/fractal-explorer \
      /usr/lib/gimp/2.0/plug-ins/ifs-compose \
      /usr/lib/gimp/2.0/plug-ins/flame \
      /usr/lib/gimp/2.0/plug-ins/cml-explorer \
      /usr/lib/gimp/2.0/plug-ins/sphere-designer \
      /usr/lib/gimp/2.0/plug-ins/lighting \
      /usr/lib/gimp/2.0/plug-ins/map-object \
      /usr/lib/gimp/2.0/plug-ins/animation-play \
      /usr/lib/gimp/2.0/plug-ins/animation-optimize \
      /usr/lib/gimp/2.0/plug-ins/imagemap \
      /usr/lib/gimp/2.0/plug-ins/van-gogh-lic \
      /usr/lib/gimp/2.0/plug-ins/sample-colorize \
      /usr/lib/gimp/2.0/plug-ins/unit-editor \
      /usr/lib/gimp/2.0/plug-ins/metadata-editor \
      /usr/lib/gimp/2.0/plug-ins/metadata-viewer \
      /usr/lib/gimp/2.0/plug-ins/goat-exercise \
      /usr/lib/gimp/2.0/plug-ins/python-console \
      /usr/lib/gimp/2.0/plug-ins/spyro-plus \
      /usr/lib/gimp/2.0/plug-ins/palette-*

# Pre-bake pluginrc + font cache on native arm64 so GIMP skips scanning plugins inside WASM!
# Also create a clean 960x600 starter canvas PNG so GIMP opens ready to draw.
RUN gimp-console-2.10 -b '(let* ((img (car (gimp-image-new 960 600 RGB))) (layer (car (gimp-layer-new img 960 600 RGB-IMAGE "Background" 100 LAYER-MODE-NORMAL)))) (gimp-image-insert-layer img layer 0 0) (gimp-context-set-background (list 248 248 246)) (gimp-drawable-fill layer FILL-BACKGROUND) (file-png-save-defaults RUN-NONINTERACTIVE img layer "/work/canvas.png" "/work/canvas.png") (gimp-quit 0))' \
    && ls -la /root/.config/GIMP/2.10/ /work/ \
    && echo "Plugin count: $(grep -c plug-in-def /root/.config/GIMP/2.10/pluginrc)"

# Launcher script: starts Xorg (auto-picking modesetting or fbdev) + openbox + GIMP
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

# Detect evdev keyboard and tablet pointer devices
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

# Pick modesetting (DRM KMS, no glamor) if /dev/dri/card0 exists, else fbdev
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

# Dark background while GIMP draws
xsetroot -solid "#2b2b2b" 2>/dev/null || true

# Start lightweight WM so dialogs work and GIMP maximizes cleanly
if ! pgrep -x openbox >/dev/null 2>&1; then
  openbox --config-file /root/.config/openbox/rc.xml >/tmp/openbox.log 2>&1 &
  sleep 0.15
fi

# Start deterministic D-Bus session so `gimp-open` opens dropped files in the existing window
if [ ! -S /tmp/dbus-session ]; then
  dbus-daemon --session --address=unix:path=/tmp/dbus-session --nofork >/tmp/dbus.log 2>&1 &
  i=0
  while [ ! -S /tmp/dbus-session ] && [ "$i" -lt 50 ]; do
    sleep 0.05
    i=$((i + 1))
  done
fi
export DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session

# Print summary of active pluginrc & input devices
echo "[gimp-run] display=$DISPLAY kbd=$KBD_DEV ptr=$PTR_DEV"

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

# Print final unpacked image footprint for easy verification
RUN du -sh /usr/lib /usr/share/gimp /usr/share/icons 2>/dev/null || true

WORKDIR /work
CMD ["gimp-run"]
