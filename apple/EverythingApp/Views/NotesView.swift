import SwiftUI
import EACore

/// Notes in nested folders, collapsed until opened (the open ones stay open on this device), with an Ideas group
/// across folders, search and an autosaving editor.
struct NotesView: View {
    @EnvironmentObject var engine: SyncEngine
    @EnvironmentObject var model: AppModel
    @State private var query = ""
    @State private var creating = false
    @State private var linked: String?
    @State private var allDiary = false
    /// The note open beside the list in a wide window.
    @State private var openNote: String?
    @AppStorage("notes.open") private var openRaw = ""
    /// Tags and links come from the model, which runs only when asked, so the GPU stays free for games.
    @State private var linking: HubClient.NoteLinking?

    private var filtered: [Entity] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return engine.notes }
        return engine.notes.filter { $0.str("title").lowercased().contains(q) || $0.str("body").lowercased().contains(q) || $0.stringArray("tags").contains { $0.lowercased().contains(q) } }
    }

    private var openSet: Set<String> { Set(openRaw.split(separator: "\n").map(String.init)) }

    /// A folder or group is open while searching, or when it was opened on this device.
    private func isOpen(_ key: String) -> Binding<Bool> {
        Binding(
            get: { !query.isEmpty || openSet.contains(key) },
            set: { open in
                guard query.isEmpty else { return }
                var s = openSet
                if open { s.insert(key) } else { s.remove(key) }
                openRaw = s.sorted().joined(separator: "\n")
            }
        )
    }

    var body: some View {
        // Worked out once each time the screen draws (each letter typed in the search): the list and the empty note
        // both read it, and it went through every note for each.
        let shown = filtered
        // A wide window: the folders stay a list, 340 points wide, and the note you click opens beside it instead of
        // over it, so the rest of the window is the note. The list keeps its swipe, folders and search.
        WideReader { wide in
            if wide {
                HStack(spacing: 0) {
                    list(shown)
                        .environment(\.noteOpener, NoteOpener(openId: openNote) { openNote = $0 })
                        .frame(width: 340)
                    Divider()
                    Group {
                        if let id = openNote, let n = engine.get(id), !n.isDeleted {
                            // A new editor for each note: what it holds is that note's own text.
                            NoteEditorView(noteId: id, besideList: true).id(id)
                        } else {
                            EmptyState(text: "Choose a note to open it here")
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else {
                list(shown)
            }
        }
        .overlay {
            if shown.isEmpty {
                if query.isEmpty {
                    EmptyState(text: "No notes", symbol: "note.text", help: "Write one here, or capture a thought and the assistant files it.",
                               actionTitle: "New note") { creating = true }
                } else {
                    EmptyState(text: "No matches", symbol: "magnifyingglass")
                }
            }
        }
        .searchable(text: $query, prompt: "Search notes")
        .navigationTitle("Notes")
        // A note asked for by a link or Spotlight opens straight away.
        .pageDestination(item: $linked) { id in NoteEditorView(noteId: id) }
        .onAppear { takeFocus() }
        .onChange(of: model.focusItemId) { _, _ in takeFocus() }
        .toolbar {
            ToolbarItem(placement: .primaryAction) { Button { creating = true } label: { Label("New", systemImage: "plus") } }
            ToolbarItem(placement: .primaryAction) {
                PageLink { NotesGraphView() } label: { Label("Map", systemImage: "point.3.connected.trianglepath.dotted") }
            }
            if let l = linking, l.waiting > 0 || l.running {
                ToolbarItem(placement: .primaryAction) {
                    // A tag with how many notes wait for tags: "Tag 4" read as four tags, not as tagging four notes.
                    Button {
                        Task { if let c = engine.client { linking = try? await c.notesLinkNow() } }
                    } label: {
                        // The badge sits inside the button's own bounds: the toolbar cut off one drawn outside them.
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: l.running ? "tag.fill" : "tag").padding(.top, 7).padding(.trailing, 9)
                            CountBadge(count: l.waiting)
                        }
                    }
                    .disabled(l.running)
                    .accessibilityLabel(l.running ? "Tagging \(l.waiting) \(l.waiting == 1 ? "note" : "notes")" : "Tag \(l.waiting) \(l.waiting == 1 ? "note" : "notes")")
                    .help("\(l.waiting) changed \(l.waiting == 1 ? "note waits" : "notes wait") for tags and links. The model reads them; it stops for any chat")
                }
            }
        }
        .task {
            while !Task.isCancelled {
                if let c = engine.client { linking = try? await c.notesLinking() }
                try? await Task.sleep(nanoseconds: 15_000_000_000)
            }
        }
        .sheet(isPresented: $creating) { NewNoteSheet() }
        .refreshable { await engine.sync() }
        #if DEBUG
        // `-EANoteOpen <words>` (DebugHooksMac): that note open beside the list, for screenshots of a wide window.
        .task {
            guard let words = UserDefaults.standard.string(forKey: "EANoteOpen")?.lowercased(), !words.isEmpty else { return }
            try? await Task.sleep(for: .seconds(1))
            openNote = engine.notes.first { $0.str("title").lowercased().contains(words) }?.id
        }
        #endif
    }

    private func list(_ notes: [Entity]) -> some View {
        let tree = NoteFolder.tree(notes)
        let ideas = NoteFolder.ideas(notes)
        // The notes last written in, as Apple Notes and Bear open with: a search shows its own matches instead.
        let recent = query.isEmpty ? NoteFolder.recent(notes) : []
        return List {
            if !recent.isEmpty {
                SwiftUI.Section {
                    ForEach(recent) { n in NoteRow(note: n, recent: true) }
                } header: {
                    Text("Recent").pinnedHeader()
                }
            }
            SwiftUI.Section {
                folders(tree, ideas)
            } header: {
                if !recent.isEmpty { Text("Folders").pinnedHeader() }
            }
        }
        .listStyle(.plain)
    }

    @ViewBuilder private func folders(_ tree: NoteFolder, _ ideas: [(form: String, label: String, notes: [Entity])]) -> some View {
        if !ideas.isEmpty {
            DisclosureGroup(isExpanded: isOpen("ideas")) {
                ForEach(ideas, id: \.form) { g in
                    DisclosureGroup(isExpanded: isOpen("ideas/\(g.form)")) {
                        ForEach(g.notes) { n in NoteRow(note: n) }
                    } label: { FolderLabel(name: g.label, count: g.notes.count) }
                }
            } label: { FolderLabel(name: "Ideas", count: ideas.reduce(0) { $0 + $1.notes.count }, symbol: "lightbulb") }
        }
        ForEach(tree.children) { f in
            FolderSection(folder: f, isOpen: isOpen, searching: !query.isEmpty, allDiary: $allDiary)
        }
        ForEach(tree.notes) { n in NoteRow(note: n) }
    }

    private func takeFocus() {
        guard let id = model.focusItemId, engine.get(id)?.kind == .note else { return }
        model.focusItemId = nil
        linked = id
    }
}

/// One folder of notes, as Writing, then Comedy inside it, then Sketches: its notes and the folders inside it.
struct NoteFolder: Identifiable {
    let name: String
    let path: String
    var notes: [Entity] = []
    var children: [NoteFolder] = []
    var count = 0
    var id: String { path }

    /// The folder tree of these notes; the root's `notes` are the ones outside any folder.
    static func tree(_ notes: [Entity]) -> NoteFolder {
        var root = NoteFolder(name: "", path: "")
        for n in notes {
            let dir = (n.str("path") as NSString).deletingLastPathComponent
            root.insert(n, parts: dir.isEmpty ? [] : dir.split(separator: "/").map(String.init), prefix: "")
        }
        root.finish()
        return root
    }

    private mutating func insert(_ n: Entity, parts: [String], prefix: String) {
        guard let first = parts.first else { notes.append(n); return }
        let p = prefix.isEmpty ? first : "\(prefix)/\(first)"
        if let i = children.firstIndex(where: { $0.path == p }) {
            children[i].insert(n, parts: Array(parts.dropFirst()), prefix: p)
        } else {
            var c = NoteFolder(name: first, path: p)
            c.insert(n, parts: Array(parts.dropFirst()), prefix: p)
            children.append(c)
        }
    }

    @discardableResult
    private mutating func finish() -> Int {
        children.sort { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        // The diary gains a note a day: newest first. Other folders by title.
        // Notes from `engine.notes` come by title already: they are only checked, not sorted again (each draw).
        let byTitle: (Entity, Entity) -> Bool = { $0.str("title").localizedCaseInsensitiveCompare($1.str("title")) == .orderedAscending }
        notes = path == "Diary"
            ? notes.sorted { $0.str("path") > $1.str("path") }
            : zip(notes, notes.dropFirst()).contains { byTitle($1, $0) } ? notes.sorted(by: byTitle) : notes
        var total = notes.count
        for i in children.indices { total += children[i].finish() }
        count = total
        return total
    }

    /// The `limit` notes edited last, newest first: the Recent section above the folders.
    static func recent(_ notes: [Entity], limit: Int = 5) -> [Entity] {
        Array(notes.sorted { $0.updated_at > $1.updated_at }.prefix(limit))
    }

    /// The folder a note is filed in, as its path names it ("Writing/Comedy"), or Notes for one outside any folder.
    static func folderName(_ note: Entity) -> String {
        let dir = (note.str("path") as NSString).deletingLastPathComponent
        return dir.isEmpty ? "Notes" : dir
    }

    /// Forms an idea can take (its tags besides `idea`), in the order the Ideas group lists them.
    static let ideaForms: [(form: String, label: String)] = [("story", "Stories"), ("film", "Films"), ("book", "Books"), ("sketch", "Sketches"), ("song", "Songs"), ("game", "Games"), ("app", "Apps"), ("invention", "Inventions"), ("business", "Businesses")]

    /// Notes tagged `idea`, by form, newest first, wherever they are filed.
    static func ideas(_ notes: [Entity]) -> [(form: String, label: String, notes: [Entity])] {
        let ideas = notes.filter { $0.stringArray("tags").contains { $0.lowercased() == "idea" } }
        var placed = Set<String>()
        var out: [(form: String, label: String, notes: [Entity])] = []
        for f in ideaForms {
            let items = ideas.filter { !placed.contains($0.id) && $0.stringArray("tags").contains { $0.lowercased() == f.form } }
            items.forEach { placed.insert($0.id) }
            if !items.isEmpty { out.append((f.form, f.label, items)) }
        }
        let rest = ideas.filter { !placed.contains($0.id) }
        if !rest.isEmpty { out.append(("other", "Other", rest)) }
        return out.map { ($0.form, $0.label, $0.notes.sorted { $0.created_at > $1.created_at }) }
    }
}

/// A folder that opens to its notes and the folders inside it.
private struct FolderSection: View {
    let folder: NoteFolder
    let isOpen: (String) -> Binding<Bool>
    let searching: Bool
    @Binding var allDiary: Bool
    private let diaryShown = 7

    var body: some View {
        DisclosureGroup(isExpanded: isOpen(folder.path)) {
            let capped = folder.path == "Diary" && !allDiary && !searching && folder.notes.count > diaryShown
            ForEach(capped ? Array(folder.notes.prefix(diaryShown)) : folder.notes) { n in NoteRow(note: n) }
            if folder.path == "Diary" && !searching && folder.notes.count > diaryShown {
                Button(allDiary ? "Last 7 days" : "All \(folder.notes.count) days") { allDiary.toggle() }
            }
            ForEach(folder.children) { c in FolderSection(folder: c, isOpen: isOpen, searching: searching, allDiary: $allDiary) }
        } label: { FolderLabel(name: folder.name, count: folder.count, symbol: "folder") }
    }
}

private struct FolderLabel: View {
    let name: String
    let count: Int
    var symbol: String = "folder"
    var body: some View {
        HStack {
            Label(name, systemImage: symbol).font(.headline)
            Spacer()
            Text("\(count)").font(.subheadline).foregroundStyle(.secondary)
        }
    }
}

/// In a wide window: which note is open beside the list, and how a row opens one there.
struct NoteOpener {
    var openId: String?
    var open: (String) -> Void
}

private struct NoteOpenerKey: EnvironmentKey { static let defaultValue: NoteOpener? = nil }

extension EnvironmentValues {
    /// Set on the notes list while it sits beside the open note; nil where a row opens its note over the list.
    var noteOpener: NoteOpener? {
        get { self[NoteOpenerKey.self] }
        set { self[NoteOpenerKey.self] = newValue }
    }
}

private struct NoteRow: View {
    @Environment(\.noteOpener) private var opener
    let note: Entity
    /// In Recent: the folder it is in and when it was last edited under its title, in place of its tags.
    var recent = false

    private var words: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(StyleGuard.dashes(note.str("title"))).font(.title3)
            if recent {
                let edited = ISO.date(note.updated_at).map { MusicTaste.ago($0) } ?? ""
                Text([NoteFolder.folderName(note), edited].filter { !$0.isEmpty }.joined(separator: "  ·  "))
                    .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            } else {
                let tags = note.stringArray("tags")
                if !tags.isEmpty { Text(tags.map { "#" + $0 }.joined(separator: " ")).font(.caption).foregroundStyle(.secondary) }
            }
        }
    }

    var body: some View {
        if let opener {
            // Beside the open note: a click opens the note there, and the open one is marked.
            Button { opener.open(note.id) } label: {
                words.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowBackground(opener.openId == note.id ? Color.secondary.opacity(0.18) : nil)
            .accessibilityAddTraits(opener.openId == note.id ? .isSelected : [])
            .deleteSwipe(note.id)
        } else {
            // A destination link, not a value: the iPhone's Library stack only takes screens as values,
            // so a note id pushed as a value was dropped and the row did nothing.
            PageLink { NoteEditorView(noteId: note.id) } label: { words }
                .deleteSwipe(note.id)
        }
    }
}

struct NewNoteSheet: View {
    @EnvironmentObject var engine: SyncEngine
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var folder = "Inbox"
    var body: some View {
        NavigationStack {
            Form {
                TextField("Title", text: $title).font(.title3)
                TextField("Folder", text: $folder)
                Text("Path: \(folder.isEmpty ? "" : folder + "/")\(SyncEngine.safeFileName(title)).md").font(.caption).foregroundStyle(.secondary)
            }
            .navigationTitle("New note")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        let path = (folder.isEmpty ? "" : folder.trimmingCharacters(in: CharacterSet(charactersIn: "/ ")) + "/") + SyncEngine.safeFileName(title) + ".md"
                        Task { _ = await engine.create(kind: .note, fields: ["title": .string(title), "body": "", "tags": [], "path": .string(path)]) }
                        dismiss()
                    }
                    .disabled(title.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 240)
        #endif
    }
}

/// Title, tags, path, markdown body. Autosaves one second after the last edit.
/// Links are derived by the hub from title mentions and the note linker, which also tags notes; Related comes from the hub.
struct NoteEditorView: View {
    @EnvironmentObject var engine: SyncEngine
    var noteId: String
    /// Open beside the notes list in a wide window, where the screen is still Notes.
    var besideList = false
    @State private var title = ""
    @State private var tags = ""
    /// The tags as loaded: they are sent only when the owner changed them here, so tags the note linker added while the
    /// note was open are not taken away by an edit to its text.
    @State private var loadedTags = ""
    // What the editor last took from the synced note: only fields typed here since go back, so a line the hub added
    // (the diary) or a move the note linker made is not undone by the next keystroke.
    @State private var loadedTitle = ""
    @State private var loadedPath = ""
    @State private var loadedBody = ""
    @State private var path = ""
    @State private var body_ = ""
    @State private var loaded = false
    @State private var dirty = false
    @State private var saveTask: Task<Void, Never>?
    @State private var savedAt: Date?
    @State private var related = RelatedResponse()
    @State private var relatedLoaded = false
    @State private var showRelated = true

    var body: some View {
        // On a wide editor (1040 points or more, as beside the notes list in a 1920 window) what is related sits in a
        // column 320 points wide beside the text, always open; narrower, or with nothing related, it is under the
        // text as before.
        WideReader { isWide in
            let wide = isWide && relatedLoaded && !related.isEmpty
            HStack(alignment: .top, spacing: 16) {
                VStack(spacing: 8) {
                    TextField("Title", text: $title).font(.title.bold()).textFieldStyle(.plain)
                    HStack {
                        TextField("tags, comma separated", text: $tags).textFieldStyle(.plain).font(.subheadline)
                        Spacer()
                        Text(savedAt.map { "Saved \($0.shortTime)" } ?? (dirty ? "Editing" : "")).font(.caption).foregroundStyle(.secondary)
                    }
                    TextField("Path", text: $path).textFieldStyle(.plain).font(.caption.monospaced()).foregroundStyle(.secondary)
                    Divider()
                    TextEditor(text: $body_)
                        .font(.body.monospaced())
                        .scrollContentBackground(.hidden)
                    if !wide { relatedSection }
                }
                if wide { relatedColumn.frame(width: 320) }
            }
        }
        .padding()
        .navigationTitle(besideList ? "Notes" : "Note")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .onAppear(perform: load)
        .task { await loadRelated() }
        .onChange(of: title) { _, _ in scheduleSave() }
        .onChange(of: tags) { _, _ in scheduleSave() }
        .onChange(of: path) { _, _ in scheduleSave() }
        .onChange(of: body_) { _, _ in scheduleSave() }
        .onChange(of: engine.get(noteId)?.updated_at) { _, _ in refreshFromHub() }
        .onDisappear { saveNow() }
    }

    @ViewBuilder
    private var relatedSection: some View {
        if relatedLoaded, !related.isEmpty {
            DisclosureGroup(isExpanded: $showRelated) {
                VStack(alignment: .leading, spacing: 4) {
                    relatedGroup("Links", related.links)
                    relatedGroup("Backlinks", related.backlinks)
                    relatedGroup("Similar", related.similar)
                }
                .padding(.top, 4)
            } label: {
                Text("Related (\(related.links.count + related.backlinks.count + related.similar.count))").font(.headline).foregroundStyle(.secondary)
            }
            .frame(maxHeight: 220)
        } else if relatedLoaded {
            Text("No related notes").font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// Beside the text on a wide editor: the same links, backlinks and similar notes, on a card as tall as they are.
    private var relatedColumn: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                Text("Related (\(related.links.count + related.backlinks.count + related.similar.count))").font(.headline).foregroundStyle(.secondary)
                relatedGroup("Links", related.links)
                relatedGroup("Backlinks", related.backlinks)
                relatedGroup("Similar", related.similar)
            }
            .gridCard()
        }
    }

    @ViewBuilder
    private func relatedGroup(_ name: String, _ items: [RelatedNote]) -> some View {
        if !items.isEmpty {
            Text(name).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            ForEach(items) { r in
                PageLink { NoteEditorView(noteId: r.id) } label: {
                    HStack {
                        Text(StyleGuard.dashes(r.title)).lineLimit(1)
                        Spacer()
                        if let w = r.why, !w.isEmpty { Text(w).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                    }
                    .padding(.vertical, 3)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func loadRelated() async {
        #if DEBUG
        // `-EANoteRelatedSample YES` (DebugHooksMac): four other notes stand in as related, for a screenshot of the
        // editor on a copy whose hub cannot be reached.
        if UserDefaults.standard.bool(forKey: "EANoteRelatedSample") {
            let others = engine.notes.filter { $0.id != noteId }.prefix(4).map { n in
                #"{"id":"\#(n.id)","title":"\#(n.str("title").replacingOccurrences(of: "\"", with: "'"))","why":"shares words"}"#
            }
            if let r = try? JSONCoding.decode(RelatedResponse.self, from: #"{"links":[],"backlinks":[],"similar":[\#(others.joined(separator: ","))]}"#) { related = r }
            relatedLoaded = true
            return
        }
        #endif
        guard let c = engine.client else { relatedLoaded = true; return }
        if let r = try? await c.related(noteId: noteId) { related = r }
        relatedLoaded = true
    }

    private func load() {
        guard !loaded, let n = engine.get(noteId), let f = n.decoded(NoteFields.self) else { return }
        title = f.title
        tags = (f.tags ?? []).joined(separator: ", ")
        loadedTags = tags
        path = f.path
        body_ = f.body ?? ""
        loadedTitle = title
        loadedPath = path
        loadedBody = body_
        loaded = true
    }

    /// The note changed elsewhere (a diary line added on the hub, the linker moved it): shown here when nothing is
    /// waiting to be saved.
    private func refreshFromHub() {
        guard loaded, !dirty, let n = engine.get(noteId), let f = n.decoded(NoteFields.self) else { return }
        let newTags = (f.tags ?? []).joined(separator: ", ")
        loadedTitle = f.title; loadedPath = f.path; loadedBody = f.body ?? ""; loadedTags = newTags
        if title != f.title { title = f.title }
        if path != f.path { path = f.path }
        if body_ != loadedBody { body_ = loadedBody }
        if tags != newTags { tags = newTags }
    }

    private func scheduleSave() {
        guard loaded else { return }
        dirty = true
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            if Task.isCancelled { return }
            await MainActor.run { saveNow() }
        }
    }

    private func saveNow() {
        guard loaded, dirty, let n = engine.get(noteId) else { return }
        var p = path.trimmingCharacters(in: .whitespaces)
        if !p.hasSuffix(".md") { p += ".md" }
        let tagList = tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "#")) }.filter { !$0.isEmpty }
        var fields: [String: JSONValue] = [:]
        if title != loadedTitle && title != n.str("title") { fields["title"] = .string(title) }
        if body_ != loadedBody {
            // Lines the hub added at the end meanwhile (a capture going into today's diary) stay after the typing.
            let synced = n.str("body")
            if synced != loadedBody, synced.hasPrefix(loadedBody) { body_ += String(synced.dropFirst(loadedBody.count)) }
            if body_ != synced { fields["body"] = .string(body_) }
        }
        if p != loadedPath && p != n.str("path") { fields["path"] = .string(p) }
        if tags != loadedTags && tagList != n.stringArray("tags") { fields["tags"] = .array(tagList.map { .string($0) }) }
        loadedTags = tags
        loadedTitle = title
        loadedPath = p
        loadedBody = body_
        dirty = false
        guard !fields.isEmpty else { return }
        Task { _ = await engine.update(noteId, fields: fields) }
        savedAt = Date()
    }
}
