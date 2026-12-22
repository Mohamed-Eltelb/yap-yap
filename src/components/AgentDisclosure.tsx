import type { AgentDestinations } from '../../electron/desktopAssistantProtocol';

// What a task sends, and where. The setting and the first-use card take their words from here, so they always say the same.
// They have to stay true to `modelObservation`, `nextDesktopAssistantAgentStep` and the driver's rule for screenshots.

/** The short version, which the card keeps in view above the rest. */
export function AgentSummary({ id, destinations: { text, image, sees } }: { id: string; destinations: AgentDestinations }) {
  return (
    <p id={id} className="yy-assistant-summary">
      Sees your screen when you ask it something and while it works: sends what’s in the window in front{image && ', with a picture of it,'} to{' '}
      <strong>{image ?? text}</strong>{image && !sees && <>, and what you say to <strong>{text}</strong></>}. It clicks and types without asking for each step.
    </p>
  );
}

export function AgentDisclosure({ destinations: { text, image, sees } }: { destinations: AgentDestinations }) {
  return (
    <>
      <p>
        For every request and every step, Yap Yap sends this to <strong>{image ?? text}</strong>: your request, recent questions and answers, also
        from earlier days, the steps so far (with text it typed and your answers to its questions), what the microphone hears, the names of your open apps, and
        the title, text, buttons, other controls (with their internal names) and field contents of whichever window is in
        front. That can include parts scrolled out of view.
      </p>
      <p>
        The microphone stays on while it works, so you can add something or say “stop”. What it hears goes to your speech provider.
      </p>
      <p>
        It opens apps, clicks and types without asking. If it is about to delete, send, pay or close a window and you didn’t ask for that, it asks
        you first. An AI decides that and can be wrong.
      </p>
      {image && (
        <p>
          A <strong>picture of the window in front</strong> goes along each time.
        </p>
      )}
      {image && !sees && (
        <p>
          Questions that have nothing to do with the screen, the check of whether you asked for a step that matters, and the plan of a drawing go to{' '}
          <strong>{text}</strong>, with the names of what they are about.
        </p>
      )}
      <p>
        The contents of password and card fields it recognises are left out
        {image ? ' and painted over in the picture. Everything else you can see there is in it' : ''}.
      </p>
    </>
  );
}
