# What the game has

Everything here works in the browser unless it says otherwise.

## Driving

| Feature | State |
| --- | --- |
| Keyboard, gamepad, touch and tilt without any setup | Done |
| Two keys and two buttons of your choice for every action | Done |
| Easy, Normal and Pro, separately for each kind of controller | Done |
| Wheel and pedals with calibration | Done |
| Force feedback in the browser (WebHID) | Done, needs more tests on real wheels |
| Force feedback in the native client (DirectInput) | Done, needs more tests on real wheels |
| Physics at 400 Hz that give the same result everywhere | Done, see [ARCHITECTURE](ARCHITECTURE.md) |
| Tires with a brush contact patch, heat, wear and three compounds | Done, see [TIRE-MODEL](TIRE-MODEL.md) |
| Smooth road surface with crown, kerbs and camber | Done, see [ROAD-SURFACE](ROAD-SURFACE.md) |
| Movable rear wing and battery inside the physics | Done |
| Damage that changes how the car drives | Done, see [SOFTBODY](SOFTBODY.md) |
| Car setup | Wing, final drive and brake balance take effect at the next start. Ghosts retain their settings. See the [driving guide](DRIVING-GUIDE.md). |

## Laps

| Feature | State |
| --- | --- |
| Timing with sectors, and a warning before a lap is lost | Done |
| Ghosts: own best, any lap on the standings, three house laps | Done |
| Medals with fixed times, and a next goal | Done |
| Racing line, braking zones and turn signs | Done |
| Guide lap and practice of single turns | Done |
| Advice after a lap, with the place where the time went | Done |
| Replay with what broke along the road, and a photo mode | Done |
| Driver page with medals, best times and a copy of the key | Done |
| Finished circuits, unranked | Done |

## Racing

| Feature | State |
| --- | --- |
| Up to seven rivals, following your pace or at a fixed level | Done |
| Pit stops, safety car with a queue and a restart (virtual in short races), stewards | Done |
| Race length up to a full Grand Prix, with pit rules the rivals keep as well | [Done](DRIVING-GUIDE.md#long-races-and-pit-rules). Intermediate tyres are missing |
| Penalties served in the pits, a new start after a red flag and a limited number of tyre sets, for you and the rivals | [Done](DRIVING-GUIDE.md#penalties), in long races |
| A long race that can be driven on after a closed tab | Done, on the player's device |
| Season of six circuits | Done, on the player's device |
| Rescue crews, and drivers who can be hurt | Done |
| Races between players | [Hosted rooms for 2–8 drivers and direct duels](ONLINE.md) are unranked. Hosted rooms require approval. Direct duels use a one-time link. Both support locally generated QR codes. Offline LAN retains manual pairing. |

## Referee and site

| Feature | State |
| --- | --- |
| Every ranked lap driven again by the server | Done |
| New circuit every three days | Done |
| Laps that wait on the device when the connection breaks | Done |
| Checks in a scheduled job for the free plan | Done |
| Play without a connection | [Local practice](../README.md) works from a checkout. Offline site startup and updates need separate verification. |
