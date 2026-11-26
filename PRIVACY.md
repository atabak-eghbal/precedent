# Precedent privacy policy

Last updated: November 26, 2026

Precedent is a Forge app for Jira and Confluence. It runs entirely on Atlassian's Forge platform ("Runs on
Atlassian"): it has no servers of its own, sends no data outside Atlassian, and calls no third-party services.

## What the app stores, and where
All data is stored in Forge storage for your site's installation and is only accessible to that installation.

- **Decisions** that people record or approve: title, statement, rationale, rule text, source page title and link,
  status, and the Atlassian account ID of the owner and of the person who recorded or approved it.
- **Checks and findings**: which work items, plans or code changes went against which decision, short quoted evidence
  from the checked text, and fingerprints of checked text (not the full text of plans or diffs).
- **Acknowledgements**: when someone chooses "Proceed anyway" or "Not a conflict", their account ID, the work item key
  and the reason they typed.
- **An activity log** of the above, kept to the most recent 500 events.

The app reads Jira work items, Confluence pages and Teamwork Graph data with the permissions of the person using it
(or, for background checks and items a person can view, of the app), only to check them against your decisions.

## What is shared
- If a site admin connects the Teamwork Graph connector, each decision is published to your organization's Teamwork
  Graph so Rovo Search and Chat can find it. Decisions captured from read-restricted Confluence pages are never
  published.
- Nothing is shared with the app's developer or any third party.

## Personal data
The only personal data the app stores is Atlassian account IDs and the text people type (decision text and
acknowledgement reasons). Account IDs are handled under Atlassian's personal data reporting for Forge apps.

## Deleting data
Uninstalling the app removes its Forge storage. Site admins can also delete decisions in the Decision Register, and
remove the Teamwork Graph connection in admin.atlassian.com.

## Contact
Questions or requests: https://github.com/atabak-eghbal/precedent/issues
