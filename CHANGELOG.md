# Changelog

## 0.3.1

- Remember what each hub is showing across a Home Assistant restart.

## 0.3.0

- Dashboard card with the app's controls: power, brightness, the pattern library
  with search, favourites and recent patterns, colours, animation, speed and
  direction, and making and saving your own patterns.

## 0.2.0

- Listen for changes the hub announces, to follow patterns and colours started in
  the phone app. Diagnostics list the latest announcements.
- Wait for the hub to settle after switching it on, so that it no longer goes back
  to its last pattern instead of the one asked for.

## 0.1.3

- Keep the browser from filling its saved Home Assistant login into the sign-in form.

## 0.1.2

- Sign in with a phone number as well as an email address.

## 0.1.1

Changes in this fork (thejamesash).

- Use tinytuya 1.22.0, the version Tuya Local pins, so both can be installed.
- Support hubs that speak local Tuya protocol 3.3 as well as 3.4.
- Set up hubs that leave out power (DP 20) until first switched on after a boot.

## 0.1.0

First public release.

- Light: on/off, brightness, HS colour, white, RGBW colour with a true white channel.
- The app's 21 animations as named effects, with direction and speed control.
- Pattern library: 1,389 bundled patterns in 72 folders, plus download of new packs
  from the Gemstone Lights website.
- Setup by Gemstone account sign-in (fetches the local key) or manual entry.
- Automatic search for the hub's LAN address, including on another subnet.
- Restart controller button.
- Actions: `play_library_pattern`, `play_pattern`, `send_raw_pattern`, `update_library`.
