# Usage design delta

- The design shows four recent requests; Usage presents the four newest rows while retaining the existing `recentUsage(db, 50)` backend query and its richer event data. The 50-row endpoint/history remains unchanged; add pagination if the product needs browsing beyond the four-row design preview.
- Quota section summary cards are a Usage-only presentation. Detailed account quota rows and account variants remain on Providers.
