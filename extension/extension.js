import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Cover} from './cover.js';
import {Marquee} from './marquee.js';

const ROOT = 'org.mpris.MediaPlayer2';
const PLAYER = ROOT + '.Player';

export default class Mujika extends Extension {
    enable() {
        this.cancel = new Gio.Cancellable();
        this.button = new St.Button({
            style_class: 'mujika-button',
            visible: false,
            can_focus: true,
            track_hover: true,
            button_mask: St.ButtonMask.PRIMARY | St.ButtonMask.SECONDARY,
        });
        const pill = new St.BoxLayout({
            style_class: 'mujika-pill',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.button.set_child(pill);
        const icon = new St.Icon({style_class: 'mujika-cover', y_align: Clutter.ActorAlign.CENTER});
        this.cover = new Cover(icon);
        this.marquee = new Marquee();
        pill.add_child(icon);
        pill.add_child(this.marquee.actor);
        this.button.connect('clicked', (_actor, button) => {
            if (button === 3)
                this.raise();
            else
                this.call(PLAYER, 'PlayPause').catch(() => {});
        });
        this.button.connect('scroll-event', (_actor, event) => this.scroll(event));

        const box = Main.panel._rightBox;
        box.insert_child_at_index(this.button, 0);
        box.connectObject('child-added', () => {
            if (box.get_first_child() !== this.button)
                box.set_child_at_index(this.button, 0);
        }, this.button);
        this.resetSwipe();
        this.watch(this.cancel);
    }

    resetSwipe() {
        this.dx = 0;
        this.dy = 0;
        this.swiped = false;
        this.lastScroll = 0;
    }

    scroll(event) {
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH ||
            event.get_scroll_source() !== Clutter.ScrollSource.FINGER)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_scroll_finish_flags() & Clutter.ScrollFinishFlags.HORIZONTAL) {
            this.resetSwipe();
            return Clutter.EVENT_STOP;
        }
        const time = event.get_time();
        if (time - this.lastScroll > 250)
            this.resetSwipe();
        this.lastScroll = time;
        const [dx, dy] = event.get_scroll_delta();
        const inverted = event.get_scroll_flags() & Clutter.ScrollFlags.INVERTED;
        this.dx += inverted ? -dx : dx;
        this.dy += dy;
        if (!this.swiped && Math.abs(this.dx) >= 1 &&
            Math.abs(this.dx) > Math.abs(this.dy) * 1.4) {
            this.swiped = true;
            this.call(PLAYER, this.dx < 0 ? 'Previous' : 'Next').catch(() => {});
        }
        return Clutter.EVENT_STOP;
    }

    async call(iface, method) {
        if (this.player)
            await Gio.DBus.session.call(this.player.owner, '/org/mpris/MediaPlayer2',
                iface, method, null, null, Gio.DBusCallFlags.NO_AUTO_START, 2000, this.cancel);
    }

    async raise() {
        const player = this.player;
        if (!player)
            return;
        const id = player.desktop.replace(/\.desktop$/, '') + '.desktop';
        const app = player.desktop && Shell.AppSystem.get_default().lookup_app(id);
        const windows = app ? app.get_windows() : [];
        if (windows.length === 1) {
            Main.activateWindow(windows[0]);
            return;
        }
        try {
            await this.call(ROOT, 'Raise');
        } catch {
            if (player.owner === this.player?.owner) {
                const window = app && app.get_windows()[0];
                if (window)
                    Main.activateWindow(window);
            }
        }
    }

    show(player) {
        if (player?.owner !== this.player?.owner)
            this.resetSwipe();
        this.player = player;
        this.button.visible = Boolean(player);
        this.cover.set(player?.track.art ?? '');
        if (!player)
            return;
        const {title, artist} = player.track;
        const text = [title, artist].filter(Boolean).join(' - ').replace(/\s+/g, ' ').trim();
        this.button.accessible_name = text;
        this.marquee.set(text);
    }

    async watch(cancel) {
        try {
            this.process = Gio.Subprocess.new(['@MUJIKAD@'], Gio.SubprocessFlags.STDOUT_PIPE);
            const stream = new Gio.DataInputStream({base_stream: this.process.get_stdout_pipe()});
            while (!cancel.is_cancelled()) {
                const [line] = await stream.read_line_async(GLib.PRIORITY_DEFAULT, cancel);
                if (line === null || cancel.is_cancelled())
                    break;
                this.show(JSON.parse(new TextDecoder().decode(line)));
            }
        } catch (error) {
            if (!cancel.is_cancelled())
                console.error(`Mujika: ${error.message}`);
        }
        if (!cancel.is_cancelled()) {
            this.process?.force_exit();
            this.process = null;
            this.show(null);
            this.retry = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
                this.retry = 0;
                this.watch(cancel);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    disable() {
        this.cancel.cancel();
        if (this.retry)
            GLib.Source.remove(this.retry);
        this.retry = 0;
        this.process?.force_exit();
        this.process = null;
        this.cover.destroy();
        this.button.destroy();
        this.marquee = this.button = this.cover = this.player = this.cancel = null;
    }
}
