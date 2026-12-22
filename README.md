# Murmline

[简体中文](README.zh-CN.md) · [Changelog](CHANGELOG.md)

Keep a private timeline inside Obsidian. Write up to 140 characters at a time, as often as you like. Your latest thought appears first, with a thin date line where one day gives way to the next.

## Install

1. Open **Settings → Community plugins** in Obsidian.
2. Select **Browse** and search for **Murmline**.
3. Select **Install**, then **Enable**.

## Write a thought

Select the feather icon in the ribbon, or open the command palette and choose **Murmline: Capture a thought** to open the timeline. To jot something down without leaving your current note or opening the timeline, run **Murmline: Quick capture**. You can assign hotkeys to either command in **Settings → Hotkeys**.

Write in the box and choose **Post**. On a keyboard, use **⌘ Enter** on Mac or **Ctrl Enter** on Windows and Linux. Enter alone starts a new line. Spaces and line breaks count toward 140, and a combined emoji such as 👨‍👩‍👧‍👦 counts as one character. If you paste more than 140 characters, you can shorten the text in place.

After posting in the timeline, the box is ready for your next thought; Quick capture closes and returns to your active note. Both entrances share one local draft per vault (including any quote target), automatically saved and restored if you close the modal, close the tab, or restart Obsidian.

## Revisit, review, or delete

Scroll back through your timeline and choose **Load earlier thoughts** for the next 50 entries. Times and day headings follow your device’s time zone. Open **Review** next to **All** and **Likes** to revisit past thoughts in three ways: **On this day** (past years on today’s date), **Calendar** (browse by month with dot indicators and read any day’s timeline), and **Random** (surface one thought uniformly from before today and switch with **Another thought**).

To remove one thought, open its **More (⋯)** menu, choose **Delete**, review the text, and confirm. Murmline follows your vault’s file deletion preference.

## Like, quote, follow-ups, copy, and search

Below each thought you can click the heart icon to save it to **Likes**, or switch between **All**, **Likes**, and **Review** below the composer. Likes are stored in the plugin’s data file without modifying your thought notes.

To respond to an earlier thought, click the quote arrow beneath it. When other thoughts directly quote a record, the direct quote count appears beside the arrow as a button—click the count to open the read-only **Follow-ups** modal and trace how that thought evolved in chronological order, or open any follow-up’s source file in a new tab. Write a new thought; the original stays the same and your reply shows a single-level quote card beneath it. Open a thought’s **More (⋯)** menu to copy the plain text, copy a note link that follows your Obsidian link format, open the source file in a new tab, or delete it.

Type in the search box to filter the whole `Murmline/` folder (or your **Likes**) by keyword, or click a `#tag` in any thought to filter by it. Typing `#` in either composer or the search box suggests existing tags, and typing `[[` in either composer suggests existing Markdown notes in your vault (showing folder paths to distinguish duplicate names). Tags such as `#reading/notes` are clickable, and searching `#reading` also finds `#reading/notes`. Results keep the timeline layout and load 50 at a time. `http(s)://` links and `[[note links]]` in thoughts are also clickable without affecting text selection.

## Your data and language

Each thought is an ordinary Markdown file in your vault’s `Murmline/` folder. You can read it after disabling the plugin. Posting works offline. Your existing vault sync, backup, and sharing settings also apply to these files.

Murmline follows the Obsidian interface language. Chinese language settings display Simplified Chinese. Other language settings display English.

## Support Murmline

If you enjoy using Murmline, you can tip the author by scanning either code.

| WeChat Pay | Alipay |
| :---: | :---: |
| <img src="assets/donations/wechat-pay.jpg" width="180" alt="WeChat Pay tip QR code"> | <img src="assets/donations/alipay.jpg" width="180" alt="Alipay tip QR code"> |
