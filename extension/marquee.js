import Clutter from 'gi://Clutter';
import St from 'gi://St';

// The fixed-layout viewport allocates its children at their natural width.
export class Marquee {
    constructor() {
        this.actor = new St.Widget({
            style_class: 'mujika-viewport',
            layout_manager: new Clutter.FixedLayout(),
            clip_to_allocation: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.row = new St.BoxLayout({
            style_class: 'mujika-tape',
            text_direction: Clutter.TextDirection.LTR,
        });
        this.label = new St.Label();
        this.copy = new St.Label({visible: false});
        this.row.add_child(this.label);
        this.row.add_child(this.copy);
        this.actor.add_child(this.row);
        this.actor.connect('notify::allocation', () => this.sync());
        this.label.connect('notify::allocation', () => this.sync());
        this.copy.connect('notify::allocation', () => this.sync());
        this.row.connect('notify::mapped', () => this.sync());
    }

    set(text, playing) {
        this.playing = playing;
        if (this.label.text === text) {
            this.sync();
            return;
        }
        this.label.text = text;
        this.copy.text = text;
        this.distance = null;
        this.sync();
    }

    sync() {
        const overflow = this.row.mapped && this.label.width > this.actor.width;
        this.copy.visible = overflow;
        const distance = overflow ? this.copy.x - this.label.x : 0;
        if (distance !== this.distance) {
            this.row.remove_transition('translation-x');
            this.row.translation_x = 0;
            this.distance = distance;
        }

        const scroll = this.row.get_transition('translation-x');
        if (!this.playing) {
            scroll?.pause();
        } else if (scroll) {
            scroll.start();
        } else if (distance > 0) {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            this.row.ease({
                translation_x: -distance,
                duration: Math.round(distance / scale / 26 * 1000),
                mode: Clutter.AnimationMode.LINEAR,
                repeatCount: -1,
            });
        }
    }
}
