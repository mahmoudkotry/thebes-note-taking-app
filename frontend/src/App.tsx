import { useEffect, useState } from "react";
import {
  call,
  encodeCreateNote,
  encodeEmpty,
  encodeNat,
  encodeUpdateNote,
  query,
} from "./thebes";

import { useTheme } from "./useTheme";
import { useMemphis } from "./useMemphis";
import MemphisGate from "./MemphisGate";

type Note = {
  id: bigint;
  title: string;
  content: string;
  createdAt: bigint;
};

export default function App() {
  const auth = useMemphis();
  const theme = useTheme();

  const [notes, setNotes] = useState<Note[]>([]);

  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");

  const [editingId, setEditingId] = useState<bigint | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load all notes from the backend.
  async function loadNotes() {
    setError(null);

    try {
      const result = await query(
        "get_notes",
        encodeEmpty()
      );

      if (Array.isArray(result)) {
        setNotes(result as Note[]);
      } else {
        throw new Error("Backend returned an unexpected value");
      }
    } catch (e) {
      setError(String(e));
    }
  }

  // Load notes when the application starts.
  useEffect(() => {
    void loadNotes();
  }, []);

  // Create a new note OR update an existing one.
  async function saveNote(e: React.FormEvent) {
    e.preventDefault();

    setError(null);

    if (!title.trim()) {
      setError("Please enter a title.");
      return;
    }

    setBusy(true);

    try {
      if (editingId === null) {
        // CREATE
        await call(
          "create_note",
          encodeCreateNote(title, content)
        );
      } else {
        // UPDATE
        await call(
          "update_note",
          encodeUpdateNote(
            editingId,
            title,
            content
          )
        );
      }

      // Clear the editor.
      setTitle("");
      setContent("");
      setEditingId(null);

      // Get the latest notes from the backend.
      await loadNotes();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // Put a note into edit mode.
  function editNote(note: Note) {
    setEditingId(note.id);
    setTitle(note.title);
    setContent(note.content);
  }

  // Cancel editing.
  function cancelEdit() {
    setEditingId(null);
    setTitle("");
    setContent("");
  }

  // Delete a note.
  async function deleteNote(id: bigint) {
    setError(null);
    setBusy(true);

    try {
      await call(
        "delete_note",
        encodeNat(id)
      );

      await loadNotes();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">

      {/* ───────── HEADER ───────── */}

      <header>

        <button
          className="theme-toggle"
          onClick={theme.toggle}
          aria-label={`Switch to ${
            theme.effective === "dark"
              ? "light"
              : "dark"
          } mode`}
          title={`Switch to ${
            theme.effective === "dark"
              ? "light"
              : "dark"
          } mode`}
        >
          {theme.effective === "dark" ? "☀" : "☾"}
        </button>

        <div className="cartouche">𓊹</div>

        <h1>notetaking</h1>

        <p className="strap">
          your notes, stored on the Thebes substrate
        </p>

      </header>

      {/* ───────── AUTH ───────── */}

      <MemphisGate auth={auth} />

      {/* ───────── NOTE EDITOR ───────── */}

      <section className="panel">

        <h2>
          {editingId === null
            ? "New note"
            : "Edit note"}
        </h2>

        <form onSubmit={saveNote}>

          <input
            value={title}
            onChange={(e) =>
              setTitle(e.target.value)
            }
            placeholder="Note title"
            aria-label="Note title"
          />

          <textarea
            value={content}
            onChange={(e) =>
              setContent(e.target.value)
            }
            placeholder="Write your note..."
            rows={8}
            aria-label="Note content"
          />

          <div>

            <button
              type="submit"
              disabled={busy}
            >
              {busy
                ? "Saving..."
                : editingId === null
                  ? "Create note"
                  : "Save changes"}
            </button>

            {editingId !== null && (
              <button
                type="button"
                onClick={cancelEdit}
                disabled={busy}
              >
                Cancel
              </button>
            )}

          </div>

        </form>

      </section>

      {/* ───────── NOTES ───────── */}

      <section className="panel">

        <h2>Your notes</h2>

        {notes.length === 0 ? (
          <p>No notes yet.</p>
        ) : (

          notes.map((note) => (

            <article
              key={note.id.toString()}
              className="note"
            >

              <h3>{note.title}</h3>

              <p>{note.content}</p>

              <div>

                <button
                  onClick={() =>
                    editNote(note)
                  }
                  disabled={busy}
                >
                  Edit
                </button>

                <button
                  onClick={() =>
                    deleteNote(note.id)
                  }
                  disabled={busy}
                >
                  Delete
                </button>

              </div>

            </article>

          ))

        )}

      </section>

      {/* ───────── ERROR ───────── */}

      {error && (
        <p className="error">
          {error}
        </p>
      )}

      <footer>
        served from the chain · Thebes
      </footer>

    </main>
  );
}