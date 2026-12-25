# Fetch real app icons for the source catalog from the App Store (iOS artwork, 512px).
# Usage: python3 scripts/fetch-icons.py   (skips files that already exist)
import json, os, sys, time, urllib.error, urllib.parse, urllib.request
OUT = os.path.join(os.path.dirname(__file__), "..", "shared", "icons", "catalog")
# id: (search term, required substring of trackName, optional sellerName substring)
APPS = {
  "applehealth": ("apple health", "Health", "Apple"), "oura": ("oura", "Oura", None), "whoop": ("whoop", "WHOOP", None),
  "strava": ("strava", "Strava", None), "garmin": ("garmin connect", "Garmin Connect", None), "myfitnesspal": ("myfitnesspal", "MyFitnessPal", None),
  "eightsleep": ("eight sleep", "Eight Sleep", None),
  "outlook": ("microsoft outlook", "Outlook", "Microsoft"), "applecalendar": ("apple calendar", "Calendar", "Apple"), "calendly": ("calendly", "Calendly", None),
  "superhuman": ("superhuman mail", "Superhuman", None),
  "whatsapp": ("whatsapp messenger", "WhatsApp Messenger", None), "slack": ("slack", "Slack", "Slack"), "telegram": ("telegram messenger", "Telegram", None),
  "discord": ("discord", "Discord", None), "signal": ("signal private messenger", "Signal", None), "teams": ("microsoft teams", "Teams", "Microsoft"),
  "linkedin": ("linkedin", "LinkedIn", "LinkedIn"),
  "notion": ("notion", "Notion", "Notion"), "obsidian": ("obsidian", "Obsidian", None), "gdocs": ("google docs", "Google Docs", "Google"),
  "evernote": ("evernote", "Evernote", None), "bear": ("bear markdown notes", "Bear", None), "dayone": ("day one journal", "Day One", None),
  "reminders": ("apple reminders", "Reminders", "Apple"), "todoist": ("todoist", "Todoist", None), "things": ("things 3", "Things 3", None),
  "gdrive": ("google drive", "Google Drive", "Google"), "dropbox": ("dropbox", "Dropbox", "Dropbox"), "onedrive": ("microsoft onedrive", "OneDrive", "Microsoft"),
  "photos": ("apple photos", "Photos", "Apple"), "gphotos": ("google photos", "Google Photos", "Google"),
  "zoom": ("zoom workplace", "Zoom", "Zoom"), "gmeet": ("google meet", "Google Meet", "Google"), "granola": ("granola ai notepad", "Granola", None),
  "otter": ("otter transcribe voice notes", "Otter", None), "fathom": ("fathom ai notetaker", "Fathom", None), "loom": ("loom screen recorder", "Loom", None),
  "linear": ("linear mobile", "Linear", "Linear"), "jira": ("jira cloud", "Jira", "Atlassian"), "github": ("github", "GitHub", "GitHub"),
  "figma": ("figma", "Figma", "Figma"), "asana": ("asana", "Asana", "Asana"), "airtable": ("airtable", "Airtable", None),
  "hubspot": ("hubspot", "HubSpot", "HubSpot"), "salesforce": ("salesforce", "Salesforce", "Salesforce"),
  "stripe": ("stripe dashboard", "Stripe", "Stripe"), "quickbooks": ("quickbooks accounting", "QuickBooks", "Intuit"), "venmo": ("venmo", "Venmo", None),
  "robinhood": ("robinhood", "Robinhood", "Robinhood"), "chase": ("chase mobile", "Chase", "JPMorgan"), "coinbase": ("coinbase", "Coinbase", "Coinbase"),
  "kindle": ("amazon kindle", "Kindle", "AMZN"), "readwise": ("readwise reader", "Reader", "Readwise"), "spotify": ("spotify music", "Spotify", "Spotify"),
  "youtube": ("youtube", "YouTube", "Google"), "x": ("x twitter", "X", "X Corp"), "reddit": ("reddit", "Reddit", "reddit"),
  "goodreads": ("goodreads", "Goodreads", None),
  "gmaps": ("google maps", "Google Maps", "Google"), "uber": ("uber request a ride", "Uber", "Uber"), "airbnb": ("airbnb", "Airbnb", "Airbnb"),
  "gemini": ("google gemini", "Google Gemini", "Google"),
  "chrome": ("google chrome", "Google Chrome", "Google"), "safari": ("safari apple", "Safari", "Apple"), "arc": ("arc search", "Arc Search", None),
}
miss = []
for id_, (term, name, seller) in APPS.items():
    dst = os.path.join(OUT, id_ + ".png")
    if os.path.exists(dst): continue
    q = urllib.parse.urlencode({"term": term, "entity": "software", "country": "us", "limit": 25})
    for wait in (0, 20, 60):
        time.sleep(wait or 2)
        try: res = json.load(urllib.request.urlopen("https://itunes.apple.com/search?" + q))["results"]; break
        except urllib.error.HTTPError: res = []
    hit = next((r for r in res if r["trackName"].lower().startswith(name.lower()) and (not seller or seller.lower() in r["sellerName"].lower())), None)
    if not hit: miss.append(id_); continue
    url = hit["artworkUrl512"].replace("512x512bb.jpg", "256x256bb.png")
    urllib.request.urlretrieve(url, dst)
    print(id_, "<-", hit["trackName"], "|", hit["sellerName"])
print("MISSING:", " ".join(miss))
