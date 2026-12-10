import Clutter from 'gi://Clutter';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

// A repeating panel animation should not hold Shell's global ease() work guard.
export function syncLoop(actor, property, end, duration, playing) {
    const loop = actor.get_transition(property);
    if (!playing || !actor.mapped) {
        if (loop?.is_playing())
            loop.pause();
    } else if (loop) {
        if (!loop.is_playing())
            loop.start();
    } else {
        const ms = adjustAnimationTime(duration);
        if (ms <= 0)
            return;
        const transition = new Clutter.PropertyTransition({
            property_name: property,
            interval: new Clutter.Interval({value_type: actor.find_property(property).value_type}),
            duration: Math.round(ms),
            repeat_count: -1,
            progress_mode: Clutter.AnimationMode.LINEAR,
        });
        transition.set_from(0);
        transition.set_to(end);
        actor.add_transition(property, transition);
    }
}
