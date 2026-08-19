import Map "mo:core/Map";
import Nat "mo:core/Nat";
import Time "mo:core/Time";
import Iter "mo:core/Iter";

persistent actor Backend {

  type Note = {
    id : Nat;
    title : Text;
    content : Text;
    createdAt : Time.Time;
  };

  var nextNoteId : Nat = 0;
  var notes : Map.Map<Nat, Note> = Map.empty();

  // Create a new note
  public func create_note(title : Text, content : Text) : async Nat {
    let noteId = nextNoteId;

    let note : Note = {
      id = noteId;
      title = title;
      content = content;
      createdAt = Time.now();
    };

    Map.add(notes, Nat.compare, noteId, note);

    nextNoteId += 1;

    noteId
  };

  // Get all notes
  public query func get_notes() : async [Note] {
    Iter.toArray(Map.values(notes))
  };

  // Get one note by ID
  public query func get_note(id : Nat) : async ?Note {
    Map.get(notes, Nat.compare, id)
  };

  // Update an existing note
  public func update_note(
    id : Nat,
    title : Text,
    content : Text
  ) : async Bool {

    switch (Map.get(notes, Nat.compare, id)) {

      case (?oldNote) {

        let updatedNote : Note = {
          id = oldNote.id;
          title = title;
          content = content;
          createdAt = oldNote.createdAt;
        };

        let _ = Map.replace(
          notes,
          Nat.compare,
          id,
          updatedNote
        );

        true
      };

      case null {
        false
      };
    };
  };

  // Delete a note
  public func delete_note(id : Nat) : async Bool {
    Map.delete(notes, Nat.compare, id)
  };
};