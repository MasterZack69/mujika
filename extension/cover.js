import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {syncLoop} from './animation.js';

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
    const pixbuf = image.has_alpha ? image : image.add_alpha(false, 0, 0, 0);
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
    constructor() {
        this.actor = new St.Widget({
            style_class: 'mujika-disc',
            layout_manager: new Clutter.BinLayout(),
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.actor.set_pivot_point(0.5, 0.5);
        this.actor.connect('notify::mapped', () => this.syncRotation());
    }

    display(gicon) {
        const previous = this.icon;
        this.outgoing?.destroy();
        this.outgoing = previous;
        previous?.remove_transition('opacity');
        if (previous)
            previous.opacity = 255;

        const icon = new St.Icon({style_class: 'mujika-cover'});
        if (gicon)
            icon.gicon = gicon;
        else
            icon.icon_name = 'audio-x-generic-symbolic';
        this.icon = icon;
        this.actor.add_child(icon);
        this.syncRotation();
        if (previous) {
            icon.opacity = 0;
            icon.ease({
                opacity: 255,
                duration: 180,
                onComplete: () => {
                    if (this.icon === icon) {
                        previous.destroy();
                        this.outgoing = null;
                    }
                },
            });
        }
    }

    clear() {
        this.request?.cancel();
        if (this.fallbackTimer) {
            GLib.Source.remove(this.fallbackTimer);
            this.fallbackTimer = 0;
        }
        this.outgoing?.destroy();
        this.icon?.destroy();
        this.icon = this.outgoing = null;
        this.url = undefined;
        this.syncRotation();
    }

    async set(url, playing) {
        this.playing = playing;
        this.syncRotation();
        if (this.url === url)
            return;
        this.url = url;
        this.request?.cancel();
        if (this.fallbackTimer) {
            GLib.Source.remove(this.fallbackTimer);
            this.fallbackTimer = 0;
        }
        if (!url) {
            // Players may publish the next title before its artwork URI.
            this.fallbackTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                this.fallbackTimer = 0;
                this.display(null);
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        const request = new Gio.Cancellable();
        this.request = request;
        let stream;
        try {
            if (/^https?:\/\//i.test(url)) {
                this.session ??= new Soup.Session({timeout: 10});
                const message = Soup.Message.new('GET', url);
                stream = await readAsync(this.session, 'send_async', 'send_finish',
                    message, GLib.PRIORITY_DEFAULT, request);
                if (message.status_code !== 200)
                    throw new Error(`HTTP ${message.status_code}`);
            } else if (url.startsWith('file:')) {
                stream = await Gio.File.new_for_uri(url).read_async(GLib.PRIORITY_DEFAULT, request);
            } else {
                throw new Error('Unsupported artwork URI');
            }
            const image = await readAsync(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish',
                stream, 64, 64, true, request);
            if (!request.is_cancelled())
                this.display(circularIcon(image));
        } catch (error) {
            if (!request.is_cancelled()) {
                this.display(null);
                console.debug(`Mujika cover: ${error.message}`);
            }
        } finally {
            if (stream)
                await readAsync(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
        }
    }

    syncRotation() {
        if (this.icon?.gicon instanceof GdkPixbuf.Pixbuf) {
            syncLoop(this.actor, 'rotation-angle-z', 360, 10000, this.playing);
        } else {
            this.actor.remove_transition('rotation-angle-z');
            this.actor.rotation_angle_z = 0;
        }
    }

    destroy() {
        this.clear();
        this.session?.abort();
    }
}
