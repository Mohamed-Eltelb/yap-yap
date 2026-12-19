import type { AgentDestinations } from '../../electron/desktopAssistantProtocol';

// What a task sends, and where. The setting and the first-use card take their words from here, so they always say the same.
// They have to stay true to `modelObservation`, `nextDesktopAssistantAgentStep` and the driver's rule for screenshots.

/** The short version, which the card keeps in view above the rest. */
export function AgentSummary({ id, destinations: { text, image } }: { id: string; destinations: AgentDestinations }) {
  return (
    <p id={id} className="yy-assistant-summary">
      Sends what’s in your windows to <strong>{text}</strong>
      {image && <>, and sometimes screenshots to <strong>{image}</strong></>}.
    </p>
  );
}

export function AgentDisclosure({ destinations: { text, image } }: { destinations: AgentDestinations }) {
  return (
    <>
      <p>
        While it works, Yap Yap sends this to <strong>{text}</strong>: your request, recent questions and answers from this
        session, the steps so far (with text it typed and your answers to its questions), the names of your open apps, and
        the title, text, buttons, other controls (with their internal names) and field contents of whichever window is in
        front. That can include parts scrolled out of view.
      </p>
      {image && (
        <p>
          If it finds few or no controls in a window, it sends <strong>all of that plus a screenshot of that window</strong>{' '}
          to <strong>{image}</strong>.
        </p>
      )}
      <p>
        The contents of password and card fields it recognises are left out
        {image ? ', but a screenshot shows whatever is visible' : ''}.
      </p>
    </>
  );
}
