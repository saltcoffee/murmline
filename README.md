# Murmline

[简体中文](README.zh-CN.md) · [Changelog](CHANGELOG.md)

Keep a private timeline inside Obsidian. Write up to 140 characters at a time, as often as you like. Your latest thought appears first, with a thin date line where one day gives way to the next.

## Install

Murmline requires Obsidian **1.8.7 or later** on desktop or mobile.

1. Download `main.js`, `manifest.json`, and `styles.css` from the latest version under [GitHub Releases](https://github.com/saltcoffee/murmline/releases).
2. In your vault, create the folder `.obsidian/plugins/murmline/` and place the three files directly inside it.
3. Restart Obsidian. In **Settings → Community plugins**, enable community plugins if prompted, then turn on **Murmline**.

If you used the original Murmur release, disable Murmur and rename your vault’s `Murmur/` folder to `Murmline/` before posting. Your existing thoughts will appear in the timeline.

## Write a thought

Select the feather icon in the ribbon, or open the command palette and choose **Murmline: Capture a thought**. You can assign this command a shortcut in **Settings → Hotkeys**.

Write in the box and choose **Post**. On a keyboard, use **⌘ Enter** on Mac or **Ctrl Enter** on Windows and Linux. Enter alone starts a new line. Spaces and line breaks count toward 140, and a combined emoji such as 👨‍👩‍👧‍👦 counts as one character. If you paste more than 140 characters, you can shorten the text in place.

After posting, the box is ready for your next thought. An unfinished draft stays in its tab while you work elsewhere. Post it before closing the tab or restarting Obsidian.

## Revisit or delete

Scroll back through your timeline and choose **Load earlier thoughts** for the next 50 entries. Times and day headings follow your device’s time zone. To remove one thought, open its **More (⋯)** menu, choose **Delete**, review the text, and confirm. Murmline follows your vault’s file deletion preference.

## Quote, copy, and search

To respond to an earlier thought, open its **More (⋯)** menu and choose **Quote**. Write a new thought; the original stays the same and your reply shows a single-level quote card beneath it. The same menu can copy the plain text, copy a note link that follows your Obsidian link format, or open the source file in a new tab.

Type in the search box to filter the whole `Murmline/` folder by keyword, or click a `#tag` in any thought to filter by it. Typing `#` in either the composer or search box suggests existing tags from your `Murmline/` folder. Tags such as `#reading/notes` are clickable, and searching `#reading` also finds `#reading/notes`. Results keep the timeline layout and load 50 at a time. `http(s)://` links and `[[note links]]` in thoughts are also clickable without affecting text selection.

## Your data and language

Each thought is an ordinary Markdown file in your vault’s `Murmline/` folder. You can read it after disabling the plugin. Posting works offline. Your existing vault sync, backup, and sharing settings also apply to these files.

Murmline follows the Obsidian interface language. Chinese language settings display Simplified Chinese. Other language settings display English.

## Support Murmline

If you enjoy using Murmline, you can tip the author by scanning either code.

| WeChat Pay | Alipay |
| :---: | :---: |
| <img src="assets/donations/wechat-pay.jpg" width="180" alt="WeChat Pay tip QR code"> | <img src="assets/donations/alipay.jpg" width="180" alt="Alipay tip QR code"> |
