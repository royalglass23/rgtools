# RGTools in ServiceM8

After activation, open **ServiceM8 → Add-ons → RGTools**. The shared home lists the dashboards you may use:

- **Work Orders** — current Kanban work orders and installation-readiness tables.
- **Loss Review** — source evidence, suggestions and human-reviewed loss reasons.
- **Quote Tracker** — tracked quote metrics, engagement, filtered lists and quote details.

Production deployment, OAuth and all three native dashboards were verified on 3 December 2026
in the linked administrator session. In the ServiceM8 add-on, linked Staff and
administrators can use Work Orders and open Loss Review to read and save decisions.
On the standalone RGTools website, Loss Review requires administrator access.
Your ServiceM8 user identifies you automatically;
there is no second RGTools staff sign-in. An administrator must link your existing user
before first access; the add-on does not create users or grant access automatically.

Quote Tracker follows your existing RGTools Quotes permissions. It is read-only inside
ServiceM8: use its period, search, filters and page controls to inspect quotes and
engagement. Creating or changing tracked links stays in the existing RGTools website.

Choose a dashboard, search and use its page controls. **Home — RGTools** returns
to your permitted dashboard list.
The source dates show which accepted data you are viewing. An empty Loss Review queue
means no review cases have reached that data store, not that no losses exist.

Work Orders keeps independent Table A/B pages and 5/10/20/50 page sizes, material
descriptions and publication history with before/after changes. **Request update**
acknowledges that an update was requested; it does not mean collection has finished.
If acceptance is uncertain, check the bot before requesting again. While the page is
visible, it checks for a newer accepted publication about every 30 seconds. Opening,
reloading or checking a publication does not start a bot run.

The RG-415 presentation candidate restores material descriptions on hover, keyboard
focus or tap. Loss Review keeps publication metadata in a source-details disclosure;
Quote Tracker uses compact metrics, progress and attention rows. These changes are
pending release and native visual acceptance.

Loss Review includes review-state/outcome filters and keeps your search, page and
filters when returning from a review. Updated source data does not replace an open
draft; a notice lets you know newer data is available.

In Loss Review, open **Review loss**, compare the confirmed staff decision with the
unreviewed suggestion, and inspect the supporting evidence. Choose **Confirm** to use
a supported suggestion or **Correct decision** to enter your own review. Choose **Unknown**
under **Outcome** when you can’t establish the reason. Click **Save decision** to record
the review. The confirmation shows its revision number. Existing decisions remain in
history. A changed source or competing review can reject a stale save and keep the draft.

Open Loss Review through **Add-ons → RGTools**. The duplicate **Review loss** shortcut
has been removed from individual job menus.
When the ten-minute session expires, the
current draft stays on screen and saving is disabled. Keep that page open to copy any
unsaved text, then reopen RGTools from ServiceM8 and compare the current case before
entering the review again. Drafts are not automatically saved or stored in the browser.

Saving a review updates the review record only. It does not change the ServiceM8 job,
send messages or release held reminders. See the [review rules](loss-review.md).
