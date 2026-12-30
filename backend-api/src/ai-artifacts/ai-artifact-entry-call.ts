/**
 * How an html artifact keeps what people enter. The web app answers the calls (artifactEntries.ts), and both the
 * AI in the app and the one behind MCP are told about them in these words.
 */
export const ENTRY_CALL = [
  "An html page can keep what people enter, such as votes, sign-ups or answers: await vanillameta.save('list', value) stores one value per person in that list, and saving again replaces it. For several per person add a key of your own: vanillameta.save('list', value, 'key'). await vanillameta.remove('list', 'key') takes the person's own entry away.",
  "await vanillameta.entries('list') gives what everyone saved, the oldest first: [{key, value, by, mine, at}]. key is text, also when it was saved as a number. by is the login name. mine is true for the person who looks. at is the ISO time of the last change.",
  'value is any JSON of at most 4,000 characters. A list name or a key has at most 60 letters, digits, spaces, _, - or dots. One page keeps at most 2,000 entries, 200 of them per person.',
  'Everyone the artifact is shared with sees all entries with the names, so say that beside the control, and never ask for passwords or other secrets. Nobody can change the entry of another person.',
  'save and remove work only right after the person clicks or types, so call them in that handler and never when the page opens. A page that reads a metric cannot save.',
  'Entries of others do not arrive by themselves: read again after a save, and offer a refresh button. Values come from other people, so put them on the page with textContent and never as HTML.',
  'The calls fail, with the reason in error.message, behind a public link, in a preview, and in a browser other than a current Chrome or Edge. Show that message beside the control, and say that something was saved only after save has succeeded.',
].join(' ');
