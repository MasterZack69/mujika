import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {syncLoop} from './animation.js';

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
        this.row.connect('style-changed', () => this.sync());
        this.row.connect('notify::mapped', () => {
            if (!this.row.mapped) {
                this.actor.remove_transition('opacity');
                this.actor.opacity = 255;
                if (this.fading) {
                    this.fading = false;
                    this.replaceText(this.nextText);
                }
            }
            this.sync();
        });
    }

    set(text, playing) {
        this.playing = playing;
        this.nextText = text;
        if (this.fading || this.label.text === text) {
            this.sync();
            return;
        }
        if (this.label.text && this.actor.mapped) {
            this.fading = true;
            this.actor.ease({
                opacity: 0,
                duration: 70,
                onComplete: () => {
                    this.fading = false;
                    this.replaceText(this.nextText);
                    this.actor.ease({opacity: 255, duration: 130});
                },
            });
        } else {
            this.replaceText(text);
        }
    }

    replaceText(text) {
        this.label.text = text;
        this.copy.text = text;
        this.distance = null;
        this.sync();
    }

    sync() {
        if (!this.row.mapped) {
            this.row.get_transition('translation-x')?.pause();
            return;
        }
        const [, textWidth] = this.label.get_preferred_width(-1);
        const overflow = textWidth > this.actor.width;
        this.copy.visible = overflow;
        const distance = overflow ? textWidth + this.row.get_theme_node().get_length('spacing') : 0;
        if (distance !== this.distance) {
            this.row.remove_transition('translation-x');
            this.row.translation_x = 0;
            this.distance = distance;
        }

        if (!overflow) {
            this.row.translation_x = Math.round((this.actor.width - textWidth) / 2);
        } else if (distance > 0) {
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            syncLoop(this.row, 'translation-x', -distance, distance / scale / 26 * 1000, this.playing);
        }
    }
}
