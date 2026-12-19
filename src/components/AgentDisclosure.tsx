import type { AgentDestinations } from '../../electron/desktopAssistantProtocol';

/**
 * What a task sends, and where. The setting and the first-use card both show this, so they always say the same.
 * It has to stay true to `modelObservation`, `nextDesktopAssistantAgentStep` and the driver's rule for screenshots.
 */
export function AgentDisclosure({ destinations: { text, image } }: { destinations: AgentDestinations }) {
  return (
    <>
      <p>
        While it works, Yap Yap sends this to <strong>{text}</strong>: your request, recent questions and answers from this
        session, the steps so far (with text it typed and your answers to its questions), the front window’s title, text,
        buttons, other controls (with their internal names) and field contents, and the names of your open apps.
      </p>
      {image && (
        <p>
          If it finds few or no controls in a window, it sends <strong>all of that plus a screenshot of the window</strong>{' '}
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
