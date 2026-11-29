# PC Remote

Lets Instinct work on this Windows PC from WhatsApp: commands, files, screenshots, mouse and keyboard, and Claude Code.

## Set up

1. Install [Tailscale](https://tailscale.com/download) and sign in. In the Tailscale admin page, choose **Disable key expiry** for this PC.
2. Run `dist\PC Remote Setup 0.1.2.exe`. Windows may warn about an unknown publisher because the installer is not signed; choose **More info → Run anyway**.
3. Open **PC Remote → Connect** and check that every setup check says OK.
4. Turn the switch **On** (Home).
5. Press **Copy instructions for Instinct** and paste them into your Instinct chat.
6. Turn on two-step verification in WhatsApp.

## Daily use

- Send Instinct a voice note, for example "find my invoice on the PC and send it to me".
- **Deleting:** Instinct shows what will be deleted and asks you. Reply "yes" or "no". You can also answer in the window on the PC. To allow only the PC, switch off **Allow confirming deletions from WhatsApp** in Settings.
- **Activity** lists every request, including refused ones.
- Closing the window keeps the app running next to the clock.

## Staying connected

Access stays On until you turn it Off or quit. The key does not expire. File download links expire after 10 minutes.

| What happens | Comes back by itself? |
|---|---|
| Internet drops | Yes |
| Public address stops working | The app tests it every 5 minutes, re-opens it, then restarts Tailscale (about 3 to 8 minutes) |
| App crashes | Yes, within about a minute (needs "Start when I sign in") |
| Restart or Windows update | After you sign in to Windows |
| Shut down or sleep | When the PC is on again |

Screenshots, mouse and keyboard need an unlocked PC. Commands and files also work while it is locked.

**Home → Address test** shows the last test. To find your PC the way the internet does, the app asks the public DNS servers 1.1.1.1 and 8.8.8.8 for its address. Restarting Tailscale disconnects it for a few seconds.

## Risks

- Whoever controls your WhatsApp, your Instinct account or the key controls this PC as administrator.
- A harmful email, web page or file could trick Instinct into running harmful commands.
- With WhatsApp confirmation on, the app cannot tell whether you really said "yes".
- The delete confirmation catches obvious delete commands and the delete tool only. Scripts, other programs and clicks inside programs can delete without asking.
- Command output, files and screenshots go to Instinct's cloud.
- The key you paste into the chat stays in the chat history. Press **New key** if the chat is exposed.
- `claude.exe` is in your user folder and is run as administrator, so software running as you could replace it.
- The activity log is a record, not protection: an administrator can erase it.

## Turn off or remove

- **Off:** the switch on Home, or the icon next to the clock. **Quit** also closes access.
- If the app shows "NOT fully closed", run `tailscale funnel status`, then `tailscale funnel --https=443 off`.
- **Remove:** Windows Settings → Apps → PC Remote → Uninstall. Logs and the key stay in `C:\ProgramData\PCRemote`; delete that folder yourself if you want them gone.

## Development

```
npm install
npm test
npm start      # runs without administrator rights; data in .dev-data
npm run dist   # builds the installer
```
