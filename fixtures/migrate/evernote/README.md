# Synthetic Evernote exports

Hand-written for Pompom's importer tests on 26 October 2026. These are not exports from an Evernote release and contain no personal data.

- `Projects.enex`: ENEX and ENML declarations, mixed-language text, lists, checkboxes, a table, timestamps, tags, reminder metadata and a link to the other export. Its embedded PNG is a generated 2 × 4 pixel picture, shown at a width of 300 without fixing its height.
- `Other.enex`: the same note title, a distinct explicit GUID, supplied notebook and stack attributes, and an unresolved GUID link. Notebook, stack and GUID fields exercise optional supplied metadata; conventional ENEX often omits them.

Hostile XML, HTML, archives, encrypted text and size limits are generated in temporary test folders by `evernote.test.ts`.
