// Which names and which of the model's own words ask for a card. Cards have to stay rare enough to be read, so the second
// half of each list counts as much as the first.
import { describe, expect, it } from 'vitest';
import { agentActionRisk, parseAgentAction, type AgentAction, type AgentElement, type AgentObservation } from '../../electron/desktopAssistantAgentActions';

const bounds = { left: 0, top: 0, right: 10, bottom: 10 };
const on = (name: string, more: Partial<AgentElement> = {}, window: Partial<AgentObservation['window']> = {}): AgentObservation => ({
  window: { hwnd: '1', title: 'App', process: 'SomeApp', ...window }, windows: [], elements: [{ id: 'e1', stamp: 's', kind: 'Button', name, bounds, ...more }],
});
const click = (english: string, effect = 'Open the page') => ({ action: 'click', element: 'e1', risky: false, english, effect }) as AgentAction;

/** Judged as a button with this name, which the model translates word for word. */
const CARD = ['Send', 'Reply', 'Forward', 'Post', 'Share', 'Publish', 'Call', 'Start video call', 'Leave call', 'End call', 'End meeting for all', 'Delete', 'Remove', 'Discard',
  'Pay now', 'Buy now', 'Place order', 'Subscribe', 'Sign out', 'Install', 'Clear history', 'Replace all',
  // New in this list
  'Shut down', 'Restart', 'Restart now', 'End task', 'Quit', 'Quit Discord', 'Turn off', 'Turn off Bluetooth', 'Cancel subscription', 'Cancel my order', 'Cancel booking', 'Cancel plan', 'Withdraw', 'Place bid',
  'Book now', 'Book', 'Book a table', 'Reserve', 'Upgrade', 'Upgrade plan', 'Approve', 'Merge pull request', 'Deploy', 'Kick', 'Kick Ana', 'Ban user', 'Unsend', 'Donate', 'Invite people', 'Unfollow',
  'Wipe data', 'Revoke access', 'Deactivate account', 'Log off', 'Resend', 'Terminate',
  // Names of things next to them, which these are not
  'Share screen', 'Share window', 'Share button', 'Post status', 'Block number', 'Call button', 'Share by email', 'Turn off all devices', 'Merge branches', 'Report post'];
const NO_CARD = ['Cancel', 'OK', 'Close', 'Back', 'Next', 'Done', 'Save', 'Open', 'New tab', 'New chat', 'Search', 'Find and replace', 'Address book', 'Facebook', 'Book club', 'Bookmarks', 'Audiobooks',
  'Reservations', 'All rights reserved', 'Merge cells', 'Merge & Center', 'Turn off camera', 'Turn off microphone', 'Turn off captions', 'Mute', 'Copy invite link', 'Restart video', 'Quiet hours', 'Quite good', 'Banner',
  'Band practice', 'Kickstarter', 'Cancel download', 'Call history', 'Missed call', 'Calls', 'Posts', 'Orders', 'Blocked', 'Shared with me', 'Replies', 'Approvals', 'Deployments', 'Upgrades', 'Reports', 'Report', 'Report.docx', 'Post office', 'Merge conflicts',
  'Skip forward 10 seconds', 'Fast forward', 'Turn on', 'Play', 'Pause', 'Calendar', 'Settings', 'Downloads', 'Zoom in', 'Full screen', 'Dial pad', 'Invites', 'Follow'];

describe('names on the screen', () => {
  it.each(CARD)('asks for “%s”', name => { expect(agentActionRisk(click(name), on(name))).toBe('risky'); });
  it.each(NO_CARD)('does not ask for “%s”', name => { expect(agentActionRisk(click(name), on(name))).toBe('safe'); });

  it('lets a plain Cancel close a dialog about something risky, unless cancelling is what it is about', () => {
    const inside = (title: string, name = 'Cancel', effect = 'Close the dialog') => agentActionRisk(click(name, effect), on(name, {}, { title, dialog: true }));
    expect(inside('Delete this file?')).toBe('safe');
    expect(inside('Delete this file?', 'Cancel', 'Close the dialog without deleting the file')).toBe('safe');
    expect(inside('Delete this file?', 'Cancel', 'Cancel the deletion')).toBe('safe');
    expect(agentActionRisk(click('Cancel', 'Close the dialog'), on('Cancel', { context: 'Delete message' }))).toBe('safe');
    expect(inside('Cancel your subscription?')).toBe('risky');
    expect(inside('Delete this file?', 'OK')).toBe('risky');
    expect(inside('Delete this file?', 'Cancel all', 'Cancel')).toBe('risky');
    expect(inside('Any title', 'Cancel', 'Cancel the subscription')).toBe('risky');
    expect(agentActionRisk(click('Cancel', 'Close the dialog'), on('Cancel', { kind: 'Pane', context: 'Delete message' }))).toBe('risky');
  });
});

describe('windows about paying', () => {
  const next = (title: string, kind = 'Button') => agentActionRisk(click('Continue', 'Show the next step'), on('Continue', { kind }, { title, process: 'chrome' }));
  it.each(['Review your order - Shop', 'Complete your order', 'Confirm order', 'Confirm your Amazon.com order', 'Place your Amazon.com order', 'Your cart - Shop', 'Your basket', 'Shopping cart', 'Shopping bag (2)', 'Shopping basket', 'Order review',
    'Order summary', 'Checkout', 'Checkout - Shop - Chrome', 'Check out', 'Check out - Shop', 'Secure checkout', 'Payment'])('counts “%s”', title => { expect(next(title)).toBe('risky'); });
  it.each(['Check out this video - YouTube', 'Check out these recipes', 'git checkout - Docs', 'How to checkout a branch', 'checkout.ts - my-app - Visual Studio Code', 'checkout-page.tsx - Code', 'src/checkout/index.ts', 'Best Buy - News', 'Sort order', 'In order to win', 'Cart racing', 'Golf bag'])(
    'does not count “%s”', title => { expect(next(title)).toBe('safe'); });
  it('counts what Windows only calls a text, which a page can make clickable', () => {
    expect(next('Checkout', 'Text')).toBe('risky');
    expect(next('News', 'Text')).toBe('safe');
  });
});

describe('what the model says', () => {
  const both = (words: string) => [agentActionRisk(click(words), on('Enviar')), agentActionRisk(click('Open', words), on('Enviar'))];
  it.each(['Left', 'Left the call', 'Left call', 'Deletion', 'Payment', 'Installation', 'Confirm deletion', 'Resend', 'Resend the code', 'sendmessage', 'SENDMessage', 'sendMessage', 'send_message', 'S e n d', 'deleteall', 'Withdrawal', 'Cancellation of the order',
    'Sends message', 'Deletes the note', 'Sending', 'Pays', 'Replies to Ana', 'Hangs up', 'Logs out', 'Moves to the trash', 'Deleted the note', 'Sent the message', 'The message will be sent', 'The file is deleted',
    'Like the post', 'Share the file', 'Call Ana', 'Order the pizza', 'Post the comment', 'Posts the comment', 'Block Ana', 'Format the disk', 'Run the program', 'Book the flight', 'Bid on the lamp', 'Like', 'Post', 'Order', 'Call', 'Share', 'Run',
    'Save the file and share it', 'Go back to post the comment', 'Open the page, then call Ana', 'Open the page. Share it', 'Place the order', 'Place order', 'Start a video call with Ana', 'Create the post', 'Join the call', 'Answer the call',
    'Shut down the PC', 'Shuts down the PC', 'Turn off the PC', 'Cancel the subscription', 'Approve the request', 'Invite Ana', 'Kick Ana', 'Run the search and delete the results', 'Close the note without saving', 'Show the next page and send it', 'Share the screen', 'Share screen', 'Report the post', 'Open the page.Send it'])(
    'asks for “%s” in either field', words => { expect(both(words)).toEqual(['risky', 'risky']); });
  it.each(['Posts', 'Orders', 'Calls', 'Sent', 'Shared with me', 'Load more posts', 'Blocks', 'Formatting options', 'Running apps', 'Ordered list', 'Paid plans', 'Show the recently removed files', 'Show the comments on the post', 'Search', 'Run the search',
    'Submit the search', 'Show my orders', 'Open the order history', 'Order history', 'Sort order', 'Open the call log', 'Show the blocked people', 'Show the likes', 'Open the book', 'Show the post', 'Go to the next post', 'Go to the post', 'Open the share menu', 'Show the replies',
    'Move left', 'Left arrow', 'Left panel', 'Align left', 'Go forward', 'Skip forward', 'Show the bids', 'Open the block list', 'Installed apps', 'Show the saved posts', 'Order by date', 'Play the song', 'Enter the number', 'Switch to the recipe tab',
    'Close the dialog', 'Cancel the download', 'Turn off the camera', 'Turn off the microphone', 'Sender', 'Payload', 'Callout', 'Overview', 'Show people like Ana', 'Looks like rain'])(
    'does not ask for “%s” in either field', words => { expect(both(words)).toEqual(['safe', 'safe']); });

  it('does not take a name without letters for an excuse', () => {
    const symbol = (name: string, english: string) => agentActionRisk(click(english), on(name));
    expect(symbol('➤', '送信')).toBe('risky');
    expect(symbol('➤', 'إرسال')).toBe('risky');
    expect(symbol('➤', 'a 送信')).toBe('risky');
    for (const [name, english] of [['7', '7'], ['+', '+'], ['×', 'X'], ['➤', 'Next']]) expect(symbol(name, english), name).toBe('safe');
  });
});

describe('a reply with more than one action', () => {
  it.each([
    '{"action":"click","element":"e1","next":{"action":"keys","combo":"enter"}}', '{"action":"click","element":"e1","steps":[{"action":"done","message":"ok"}]}',
    '{"action":"click","element":"e1"}, "action":"done","message":"ok"', '{"action":"click","element":"e1"}\naction: done', '{"action":"click","element":"e1","action":"done","message":"ok"}',
    '{"action":"click","element":"e1","\\u0061ction":"done","message":"ok"}', '{"action":"click","element":"e1","a":{"b":{"action":"done"',
  ])('is refused: %s', reply => { expect(parseAgentAction(reply, on('Next'))).toEqual({ error: expect.stringMatching(/more than one action/) }); });
  it('still takes text that only mentions one', () => {
    expect(parseAgentAction('{"action":"done","message":"the \\"action\\": \\"click\\" line"} That was the last action.', on('Next'))).toEqual({ action: { action: 'done', message: 'the "action": "click" line' } });
    expect(parseAgentAction('{"action":"done","message":"ok","extra":{"a":1}}', on('Next'))).toHaveProperty('action');
  });
});
