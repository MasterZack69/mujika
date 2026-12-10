import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

function readAsync(object, start, finish, ...args) {
    return new Promise((resolve, reject) => {
        object[start](...args, (_source, result) => {
            try {
                resolve(object[finish](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

function circularIcon(image) {
    const pixbuf = image.add_alpha(false, 0, 0, 0);
    const size = Math.min(pixbuf.width, pixbuf.height);
    const x0 = Math.floor((pixbuf.width - size) / 2);
    const y0 = Math.floor((pixbuf.height - size) / 2);
    const pixels = pixbuf.read_pixel_bytes().get_data();
    const rgba = new Uint8Array(size * size * 4);
    const radius = size / 2;

    for (let y = 0; y < size; y++) {
        const start = (y0 + y) * pixbuf.rowstride + x0 * 4;
        const row = rgba.subarray(y * size * 4, (y + 1) * size * 4);
        row.set(pixels.subarray(start, start + size * 4));
        for (let x = 0; x < size; x++) {
            const edge = radius + 0.5 - Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
            row[x * 4 + 3] *= Math.max(0, Math.min(1, edge));
        }
    }

    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(rgba),
        GdkPixbuf.Colorspace.RGB, true, 8, size, size, size * 4);
}

export class Cover {
    constructor(icon) {
        this.icon = icon;
        icon.set_pivot_point(0.5, 0.5);
        this.session = new Soup.Session({timeout: 10});
    }

    async set(url, playing) {
        this.playing = playing;
        if (this.url === url) {
            this.syncRotation();
            return;
        }
        this.icon.remove_transition('rotation-angle-z');
        this.icon.rotation_angle_z = 0;
        this.url = url;
        this.request?.cancel();
        this.icon.icon_name = 'audio-x-generic-symbolic';
        if (!url)
            return;
        const request = new Gio.Cancellable();
        this.request = request;
        let stream;
        try {
            if (/^https?:\/\//i.test(url)) {
                const message = Soup.Message.new('GET', url);
                stream = await readAsync(this.session, 'send_async', 'send_finish',
                    message, GLib.PRIORITY_DEFAULT, request);
                if (message.status_code !== 200)
                    return;
            } else if (url.startsWith('file:')) {
                stream = await Gio.File.new_for_uri(url).read_async(GLib.PRIORITY_DEFAULT, request);
            } else {
                return;
            }
            const image = await readAsync(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish',
                stream, 64, 64, true, request);
            if (!request.is_cancelled()) {
                this.icon.gicon = circularIcon(image);
                this.icon.ease({
                    rotation_angle_z: 360,
                    duration: 18000,
                    mode: Clutter.AnimationMode.LINEAR,
                    repeatCount: -1,
                });
                this.syncRotation();
            }
        } catch (error) {
            if (!request.is_cancelled())
                console.debug(`Mujika cover: ${error.message}`);
        } finally {
            if (stream)
                await readAsync(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
    }

    syncRotation() {
        const spin = this.icon.get_transition('rotation-angle-z');
        if (this.playing)
            spin?.start();
        else
            spin?.pause();
    }

    destroy() {
        this.request?.cancel();
        this.session.abort();
    }
}
