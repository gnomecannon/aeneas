import SwiftUI
import PhotosUI
import EACore

/// Chats live on the hub, so a chat started on the phone continues on the Mac. This store keeps the list and the
/// chats already opened on disk so they still show when the hub is out of reach.
@MainActor
final class ChatStore: ObservableObject {
    @Published var items: [AISessionItem] = []
    @Published var current: AISession?
    private var cache: [String: AISession] = [:]
    private let url: URL
    /// The chat last asked for, so a reply from the hub for a chat already left behind does not replace the screen.
    private var wanted: String?
    /// The chats Use Claude is on for. Each chat has its own choice, off for a new one, as on the web; it was one
    /// switch for every later chat on the device.
    @Published private(set) var cloudChats: Set<String> = []

    private struct Disk: Codable { var items: [AISessionItem]; var sessions: [String: AISession]; var cloud: [String]? }

    init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? URL(fileURLWithPath: NSTemporaryDirectory())
        url = dir.appendingPathComponent("EverythingApp", isDirectory: true).appendingPathComponent("chats.json")
        if let d = try? Data(contentsOf: url), let disk = try? JSONDecoder().decode(Disk.self, from: d) { items = disk.items; cache = disk.sessions; cloudChats = Set(disk.cloud ?? []) }
    }

    func usesCloud(_ id: String?) -> Bool { id.map(cloudChats.contains) ?? false }

    func setCloud(_ on: Bool, for id: String) {
        if on { cloudChats.insert(id) } else { cloudChats.remove(id) }
        save()
    }

    private func save() {
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        // Keep the 30 most recent chats on disk; the hub has the rest.
        let keep = Set(items.prefix(30).map(\.session_id))
        // A reply in progress is the hub's to report; a cached flag would show a spinner forever when offline.
        let disk = Disk(items: items, sessions: cache.filter { keep.contains($0.key) }.mapValues { var s = $0; s.working = nil; return s },
                        cloud: cloudChats.filter(keep.contains).sorted())
        // Complete protection: the copy of the chats is read only by the open Assistant screen.
        if let d = try? JSONEncoder().encode(disk) { try? DataProtection.write(d, to: url, .complete) }
    }

    func refresh(_ client: HubClient) async {
        #if DEBUG
        // -EAChatSample: the made-up chats stay on screen (a hub that answers used to replace them with its own).
        if UserDefaults.standard.bool(forKey: "EAChatSample") { return }
        #endif
        guard let list = try? await client.aiSessions() else { return }
        items = list
        save()
    }

    func open(_ id: String, client: HubClient?) async {
        wanted = id
        if let c = cache[id] { current = c }
        guard let client = client, let s = try? await client.aiSession(id) else { return }
        cache[id] = s
        if wanted == id { current = s }
        save()
    }

    /// A new chat exists only on this device until its first message reaches the hub.
    func newChat() {
        let now = ISO8601DateFormatter().string(from: Date())
        wanted = nil
        current = AISession(session_id: UUID().uuidString.lowercased(), title: "New chat", task_type: "auto", created_at: now, last_at: now, messages: [], summary: nil, pending_action: nil)
    }

    /// Show the user's turn at once, before the hub answers.
    func appendLocal(_ m: AIStoredMessage) {
        guard var s = current else { return }
        s.messages.append(m)
        if s.title == "New chat", !m.content.isEmpty { s.title = String(m.content.prefix(60)) }
        current = s
    }

    /// Erase every chat on the hub and every copy on this device.
    func wipeAll(client: HubClient?) async throws {
        try await client?.wipeAISessions()
        items = []
        cache = [:]
        cloudChats = []
        current = nil
        try? FileManager.default.removeItem(at: url)
    }

    func delete(_ id: String, client: HubClient?) async {
        try? await client?.deleteAISession(id)
        items.removeAll { $0.session_id == id }
        cache[id] = nil
        cloudChats.remove(id)
        if current?.session_id == id { current = nil }
        save()
    }

    #if DEBUG
    /// `-EAChatSample YES` (DebugHooksMac): three made-up chats with the first one open, for screenshots on a copy
    /// whose hub has none. Nothing is written to disk and nothing is sent.
    func debugSample() {
        let now = ISO8601DateFormatter().string(from: Date())
        let titles = ["Order to swap the NAS disks", "Gift ideas for Jamie", "Why the hub backup ran late"]
        let list = titles.enumerated().map { i, t in
            #"{"session_id":"debug-chat-\#(i)","title":"\#(t)","task_type":"auto","created_at":"\#(now)","last_at":"\#(now)","message_count":4,"preview":""}"#
        }
        if let made = try? JSONDecoder().decode([AISessionItem].self, from: Data("[\(list.joined(separator: ","))]".utf8)) { items = made }
        current = AISession(session_id: "debug-chat-0", title: titles[0], task_type: "auto", created_at: now, last_at: now, messages: [
            AIStoredMessage(role: .user, content: "I have four 4 TB drives in the NAS and four 12 TB ones on the desk. What order should I swap them in?"),
            AIStoredMessage(role: .assistant, content: """
            Swap one disk at a time and let the pool finish resilvering before you touch the next one. With RAIDZ2 the pool survives two missing disks, but a resilver is the moment a second disk is most likely to fail, so keeping it to one at a time leaves you a spare disk of safety for the whole job.

            1. Copy everything to the 8 TB USB drive first, and check the copy opens.
            2. Take the first 4 TB disk offline, pull it, put a 12 TB disk in its bay and start the replace.
            3. Wait until the pool says it is healthy again, then read the new disk's SMART values.
            4. Repeat for the other three disks. The extra space shows up after the last one.

            The whole job is four resilvers, each about a day on disks this size. Nothing needs to stay switched off in between.
            """),
            AIStoredMessage(role: .user, content: "How long does one resilver take?"),
            AIStoredMessage(role: .assistant, content: "On this pool about 20 to 26 hours each, going by the last scrub, which read the same data in 19 hours.")
        ])
    }
    #endif
}

/// An image picked or taken for the next message, already shrunk to JPEG.
struct PendingImage: Identifiable, Equatable {
    let id = UUID()
    let jpeg: Data
}

struct AssistantView: View {
    @EnvironmentObject var engine: SyncEngine
    @EnvironmentObject var model: AppModel
    @StateObject private var store = ChatStore()
    @StateObject private var dictation = DictationController()
    @State private var input = ""
    /// Add a task puts its start in the box and the cursor after it, for the task to be typed.
    @FocusState private var inputFocused: Bool
    @State private var images: [PendingImage] = []
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var creatingImage = false
    @State private var pickingPhotos = false
    @State private var pickingFromGallery = false
    @State private var streaming = ""
    @State private var busy = false
    @State private var error: String?
    @State private var showLedger = false
    @State private var toolStatus: String?
    @State private var pending: PendingAction?
    /// The assistant asked for this iPhone's newest photos: nothing is read or sent until the person says so here.
    @State private var photoAsk: PhotosRequest?
    @State private var photoClient: HubClient?
    @State private var ai: AICapabilities?
    @State private var confirmDelete = false
    @State private var showChats = false
    @State private var busySince = Date()
    /// Set when dictation put words in the box, so the reply to that message is read aloud.
    @State private var voiceTurn = false
    @AppStorage("speakVoiceReplies") private var speakVoiceReplies = true
    /// Talking ends by itself: a pause after you speak sends the message, with no second tap.
    @AppStorage("sendOnPause") private var sendOnPause = true
    @ObservedObject private var speaker = ReplySpeaker.shared

    private var sessionId: String? { store.current?.session_id }
    /// Use Claude for the chat on screen: its own choice, and only while the hub has a cloud model.
    private var allowCloud: Bool { ai?.cloud == true && store.usesCloud(sessionId) }
    private var useClaude: Binding<Bool> {
        Binding(get: { store.usesCloud(sessionId) }, set: { on in if let id = sessionId { store.setCloud(on, for: id) } })
    }
    /// Kept short: a long title pushes the New chat and Chats buttons into an overflow menu on the iPhone.
    private var barTitle: String {
        let t = store.current?.title ?? "Assistant"
        return t.count > 17 ? String(t.prefix(16)).trimmingCharacters(in: .whitespaces) + "\u{2026}" : t
    }
    private var ledger: LedgerFields? {
        guard let id = sessionId else { return nil }
        return engine.ledger(for: id)?.decoded(LedgerFields.self)
    }

    var body: some View {
        // A wide window: every chat in a column 300 points wide beside the conversation, so another chat is one
        // click away. The conversation is then at most 980 points wide, as in the web app, and its turns at most
        // 760 (a readable line), so a question and its answer stay close together instead of at the two edges of
        // the window. On a narrow one the chats stay behind the Chats button, as before.
        WideReader { wide in
            HStack(spacing: 0) {
                if wide {
                    // Switching chats mid-reply would show the reply in the wrong chat, so the column waits too.
                    ChatRows(store: store, currentId: sessionId,
                             onOpen: { id in Task { await store.open(id, client: engine.client); syncPending() } },
                             onErase: { erase($0) })
                        .frame(width: 300)
                        .disabled(busy)
                    Divider()
                }
                VStack(spacing: 10) {
                    header
                    // No model chosen on the hub yet (setup's model step was skipped): say where to set one up, instead
                    // of a chat whose every reply fails. Model setup is in Aeneas on the web, Windows or Android.
                    if ai?.model_set == false {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Set up a model first").font(.headline)
                            Text("The assistant needs a model to answer. Choose one in the hub's setup: open Aeneas in a web browser on the computer the hub runs on, or in the Windows or Android app, then Settings, Set up, The model.")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                    }
                    messages
                    if showsStarters { starters }
                    composer
                }
                .padding()
                .environment(\.chatTurnWidth, wide ? 760 : nil)
                .frame(maxWidth: wide ? 980 : .infinity)
                if wide { Spacer(minLength: 0) }
                if showLedger, let id = sessionId {
                    Divider()
                    LedgerPanel(sessionId: id).frame(width: 280)
                }
            }
        }
        .navigationTitle(barTitle)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            // Switching chats mid-reply would show the reply in the wrong chat, so both wait until it is stored.
            ToolbarItem(placement: .primaryAction) {
                Button { startChat() } label: { Label("New chat", systemImage: "square.and.pencil") }.disabled(busy)
            }
            ToolbarItem(placement: .primaryAction) {
                Button { showChats = true } label: { Label("Chats", systemImage: "list.bullet") }.disabled(busy)
            }
            if ledger != nil {
                ToolbarItem(placement: .automatic) { Button { showLedger.toggle() } label: { Label("Ledger", systemImage: "sidebar.right") } }
            }
        }
        // Tapping the title opens this chat's own menu; erasing every chat is only in the chat list, two menus deep.
        .toolbarTitleMenu {
            Toggle(isOn: $speakVoiceReplies) { Label("Speak answers to voice messages", systemImage: "speaker.wave.2") }
            Toggle(isOn: $sendOnPause) { Label("Send when I stop talking", systemImage: "waveform.badge.checkmark") }
            Button(role: .destructive) { confirmDelete = true } label: { Label("Erase this chat", systemImage: "trash") }
                .disabled(store.current?.messages.isEmpty ?? true || busy)
        }
        .confirmationDialog("Erase this chat?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Erase chat", role: .destructive) { if let id = sessionId { erase(id) } }
        } message: { Text("It is erased on every device and cannot be undone.") }
        .confirmationDialog(photoAsk.map { "Send \($0.count) \($0.count == 1 ? "photo" : "photos")?" } ?? "Send photos?",
                            isPresented: Binding(get: { photoAsk != nil }, set: { if !$0, photoAsk != nil { answerPhotos(send: false) } }),
                            titleVisibility: .visible) {
            Button("Send") { answerPhotos(send: true) }
            Button("Do not send", role: .cancel) { answerPhotos(send: false) }
        } message: {
            Text("The assistant asked for your newest photos. They go to your hub for this answer only.")
        }
        .sheet(isPresented: $showChats) {
            ChatListSheet(store: store, currentId: sessionId,
                          onOpen: { id in Task { await store.open(id, client: engine.client); syncPending() } },
                          onNew: { startChat() },
                          onErase: { erase($0) },
                          onEraseAll: eraseAll)
        }
        .task {
            #if DEBUG
            if UserDefaults.standard.bool(forKey: "EAChatSample") { store.debugSample() }
            // -EAMailProposalDemo: a made-up chat whose reply has a mail for you to send (MailProbe).
            if UserDefaults.standard.bool(forKey: "EAMailProposalDemo") { store.current = MailProbe.demoChat() }
            #endif
            // The hub reads the shared start of every chat into the model's cache while the owner types.
            if let c = engine.client { Task { try? await c.warmAssistant() } }
            // Read only; the mic button asks on its first tap.
            dictation.refreshAuthorization()
            if let c = engine.client {
                ai = try? await c.health().ai
                await store.refresh(c)
                if let id = model.openChatId { model.openChatId = nil; await store.open(id, client: c); syncPending() }
                // The newest conversation, not a capture's filing thread: a question typed there would join that capture.
                // A question started on another screen gets a new chat of its own instead.
                if store.current == nil, model.assistantPrefill == nil, let first = store.items.first(where: { !$0.session_id.hasPrefix("capture-") }) { await store.open(first.session_id, client: c); syncPending() }
            }
            if store.current == nil { store.newChat() }
            takePrefill()
        }
        // A chat asked for from elsewhere (a capture's thread, Siri) waits while a reply streams, as New chat and Chats
        // do: opening it then put the reply's end into the chat on screen, over the one asked for.
        .onChange(of: model.openChatId) { _, _ in openRequestedChat() }
        .onChange(of: model.assistantPrefill) { _, _ in takePrefill() }
        .onChange(of: busy) { _, now in if !now { openRequestedChat(); takePrefill() } }
        // While the hub is still answering in this chat (from anywhere), re-read it until the reply lands.
        .task(id: store.current?.working?.since) {
            guard let id = sessionId, store.current?.working != nil else { return }
            while !Task.isCancelled, !busy, store.current?.session_id == id, store.current?.working != nil {
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                if Task.isCancelled { return }
                await store.open(id, client: engine.client)
            }
            syncPending()
        }
        .onChange(of: photoItems) { _, items in loadPhotos(items) }
        .sheet(isPresented: $creatingImage) { ImageComposerView() }
        .photosPicker(isPresented: $pickingPhotos, selection: $photoItems, maxSelectionCount: max(1, 4 - images.count), matching: .images)
        .sheet(isPresented: $pickingFromGallery) {
            GalleryPicker { id in
                Task {
                    if images.count < 4, let d = await HubImageCache.shared.data(id, client: engine.client), let jpeg = ImageShrinker.jpeg(from: d) {
                        images.append(PendingImage(jpeg: jpeg))
                    }
                }
            }
        }
        .onChange(of: dictation.listening) { _, on in if !on { placeTranscript() } }
        // Leaving the tab while listening kept the microphone on and the words where the next start cleared them:
        // it stops, and the words go in the box.
        .onDisappear { if dictation.listening { dictation.stop(); placeTranscript() } }
        #if DEBUG
        .onReceive(NotificationCenter.default.publisher(for: .debugPressMic)) { _ in if model.isOn(.voice) { tapMic() } }
        #endif
    }

    private func openRequestedChat() {
        guard let id = model.openChatId, !busy else { return }
        model.openChatId = nil
        Task { await store.open(id, client: engine.client); syncPending() }
    }

    /// Words from another screen (Reference, Ask about this page): a new chat with them in the box, for the person to
    /// finish and send. Waits while a reply streams, as a chat asked for does.
    private func takePrefill() {
        guard let text = model.assistantPrefill, !busy else { return }
        model.assistantPrefill = nil
        startChat()
        input = text
    }

    private var header: some View {
        VStack(spacing: 8) {
            StatusBanner()
            if ai?.cloud == true {
                HStack {
                    Spacer()
                    // Only offered when the hub has a cloud model (Claude) set up; otherwise it would do nothing.
                    Toggle("Use Claude", isOn: useClaude).toggleStyle(.switch)
                        .help("Sends this chat to Claude in the cloud, with private details removed. Work items are never sent.")
                }
            }
        }
    }

    private var messages: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if let s = store.current {
                        ForEach(Array(s.messages.enumerated()), id: \.offset) { i, m in
                            ChatBubble(message: m, styled: engine.styled, speakId: "\(s.session_id):\(i)").id(i)
                        }
                    }
                    if !streaming.isEmpty {
                        ChatBubble(message: AIStoredMessage(role: .assistant, content: streaming), styled: { $0 }).id("streaming")
                    }
                    if busy {
                        WorkingIndicator(status: toolStatus ?? (streaming.isEmpty ? "Thinking" : "Writing"), since: busySince).id("working")
                    } else if let w = store.current?.working {
                        // Started on another device, or before this screen was left and opened again.
                        WorkingIndicator(status: w.status ?? w.tool.map(ToolAction.label) ?? "Thinking", since: Self.date(w.since) ?? Date()).id("working")
                    }
                    if let p = pending, !busy {
                        ApprovalCard(action: p, onRun: { approve(p) }).id("approval")
                    }
                    if let e = error { Text(e).foregroundStyle(.dangerText).font(.footnote) }
                }
                .padding(.vertical, 4)
            }
            #if os(iOS)
            // Tapping the conversation lowers the keyboard, as in Messages.
            .simultaneousGesture(TapGesture().onEnded { KeyboardWatcher.dismiss() })
            #endif
            .onChange(of: streaming) { _, _ in proxy.scrollTo("working", anchor: .bottom) }
            // While working, the indicator is the last row and stays in view; it is laid out a moment after the turn.
            .onChange(of: busy || store.current?.working != nil) { _, on in
                if on { Task { @MainActor in await Task.yield(); withAnimation { proxy.scrollTo("working", anchor: .bottom) } } }
            }
            .onChange(of: store.current?.messages.count) { _, n in
                if busy || store.current?.working != nil {
                    Task { @MainActor in await Task.yield(); proxy.scrollTo("working", anchor: .bottom) }
                } else if let n = n, n > 0 { proxy.scrollTo(n - 1, anchor: .bottom) }
            }
            .onChange(of: pending) { _, p in if p != nil { proxy.scrollTo("approval", anchor: .bottom) } }
        }
    }

    /// A new chat with nothing in it yet, and a model to answer: the starters show. With no model, the card that
    /// says to set one up is all there is, since every starter would fail.
    private var showsStarters: Bool {
        guard let s = store.current else { return false }
        return s.messages.isEmpty && !busy && s.working == nil && ai?.model_set != false
    }

    /// As in the ChatGPT and Claude apps: one line on what it can do and four questions right above the box, so a
    /// first message is one tap away. A paragraph listing everything it could do used to sit here.
    private var starters: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(AssistantStarter.intro).font(.callout).foregroundStyle(.secondary)
            // A Grid, not a lazy one: its rows take the taller card's height for both cards.
            let all = AssistantStarter.all
            Grid(horizontalSpacing: 10, verticalSpacing: 10) {
                ForEach(Array(stride(from: 0, to: all.count, by: 2)), id: \.self) { i in
                    GridRow {
                        starterCard(all[i])
                        if i + 1 < all.count { starterCard(all[i + 1]) }
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func starterCard(_ s: AssistantStarter) -> some View {
        Button { start(s) } label: {
            HStack(spacing: 8) {
                Image(systemName: s.symbol).foregroundStyle(.tint)
                Text(s.label).font(.subheadline).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(12)
            // Both cards in a row as tall as the taller one, so the grid reads as one block.
            .frame(maxWidth: .infinity, minHeight: 52, maxHeight: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
            .contentShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityHint(s.sends ? "Sends it" : "Puts it in the message box")
    }

    /// A starter that asks goes at once, as if typed and sent; Add a task waits in the box for the task.
    private func start(_ s: AssistantStarter) {
        input = s.prompt
        if s.sends, engine.client != nil { send() } else { inputFocused = true }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !images.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(images) { img in
                            ZStack(alignment: .topTrailing) {
                                ImageFromData(data: img.jpeg).frame(width: 64, height: 64).clipShape(RoundedRectangle(cornerRadius: 8))
                                Button { images.removeAll { $0.id == img.id } } label: { Image(systemName: "xmark.circle.fill") }
                                    .buttonStyle(.borderless).accessibilityLabel("Remove image")
                            }
                        }
                    }
                }
            }
            if dictation.listening {
                Label(dictation.transcript.isEmpty ? (sendOnPause ? "Listening. It sends when you stop talking." : "Listening. Tap the mic again when you are done.") : dictation.transcript, systemImage: "waveform")
                    .font(.callout).foregroundStyle(.secondary).lineLimit(4)
            } else if let p = dictation.refused {
                PermissionOffNote(permission: p)
            } else if let e = dictation.error {
                Text(e).font(.caption).foregroundStyle(.warnText)
            } else if let n = dictation.notice {
                Text(n).font(.caption).foregroundStyle(.warnText)
            }
            ImageJobsStrip()
            HStack(alignment: .bottom, spacing: 8) {
                // One button for pictures: attach from Photos or the gallery, or create a new image.
                Menu {
                    Button { creatingImage = true } label: { Label("Create image", systemImage: "wand.and.stars") }
                    if ai?.images != false {
                        // A PhotosPicker inside a Menu closes with the menu and never opens; the picker hangs off the screen instead.
                        Button { pickingPhotos = true } label: { Label("Attach photo", systemImage: "photo") }
                        Button { pickingFromGallery = true } label: { Label("Attach from Image Gallery", systemImage: "photo.on.rectangle") }
                    }
                } label: {
                    Image(systemName: "plus.circle").font(.system(size: 26))
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
                .disabled(busy)
                .accessibilityLabel("Pictures")
                TextField("Message", text: $input, axis: .vertical).textFieldStyle(.roundedBorder).font(.title3).lineLimit(1...6)
                    .focused($inputFocused)
                // Voice off (Settings, Modules): no microphone button.
                if model.isOn(.voice) {
                    Button { tapMic() } label: {
                        Image(systemName: dictation.listening ? "stop.circle.fill" : "mic.circle").font(.system(size: 30))
                            .foregroundStyle(dictation.listening ? AnyShapeStyle(Color.red) : AnyShapeStyle(.tint))
                    }
                    .buttonStyle(.borderless)
                    // The first tap asks for the microphone. After a refusal it stays tappable: a tap says why again,
                    // with the way to the system's settings above the box.
                    .disabled(busy)
                    .accessibilityLabel(dictation.listening ? "Stop listening" : "Talk")
                }
                if busy || store.current?.working != nil {
                    ProgressView().frame(width: 34, height: 34).accessibilityLabel("Working on your message")
                } else {
                    Button { send() } label: { Image(systemName: "arrow.up.circle.fill").font(.system(size: 34)) }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Send")
                        .disabled((input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && images.isEmpty) || engine.client == nil)
                        .keyboardShortcut(.return, modifiers: .command)
                }
            }
        }
    }

    private func startChat() {
        store.newChat()
        pending = nil
        error = nil
        images = []
    }

    private func syncPending() { pending = store.current?.pending_action }

    static func date(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    private func erase(_ id: String) {
        Task {
            await store.delete(id, client: engine.client)
            if store.current == nil { startChat() }
        }
    }

    private func eraseAll() {
        Task {
            do { try await store.wipeAll(client: engine.client); startChat() } catch { self.error = (error as? HubError)?.errorDescription ?? error.localizedDescription }
        }
    }

    /// The mic button: listen, or stop listening.
    private func tapMic() {
        if dictation.listening { dictation.stop(); return }
        // The microphone would hear the reply being read.
        speaker.stop()
        dictation.pauseToStop = sendOnPause ? Self.pauseToSend : nil
        Task { await dictation.startAsking() }
    }

    /// The last words arrive just after stopping: they are placed once they are in.
    private func placeTranscript() {
        Task { @MainActor in
            await dictation.finished()
            let t = dictation.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return }
            input = input.isEmpty ? t : input + (input.hasSuffix(" ") ? "" : " ") + t
            dictation.transcript = ""
            voiceTurn = true
            // Stopped by a pause (not a tap): sent as it is, the same as tapping send.
            if dictation.stoppedOnPause, sendOnPause, !busy, store.current?.working == nil, engine.client != nil { send() }
        }
    }

    /// How long a pause after speaking ends it. Long enough for a breath in the middle of a sentence.
    static let pauseToSend: TimeInterval = 1.6

    private func loadPhotos(_ items: [PhotosPickerItem]) {
        guard !items.isEmpty else { return }
        Task {
            for item in items.prefix(4 - images.count) {
                guard let data = try? await item.loadTransferable(type: Data.self), let jpeg = ImageShrinker.jpeg(from: data, maxBytes: 3_000_000) else {
                    error = "Could not read that image."
                    continue
                }
                images.append(PendingImage(jpeg: jpeg))
            }
            photoItems = []
        }
    }

    private func send() {
        if dictation.listening { dictation.stop() }
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !images.isEmpty else { return }
        let b64 = images.map { $0.jpeg.base64EncodedString() }
        input = ""
        images = []
        if store.current == nil { store.newChat() }
        store.appendLocal(AIStoredMessage(role: .user, content: text, at: ISO8601DateFormatter().string(from: Date())))
        // A reply that is not a plain yes sets a waiting command aside on the hub (a yes runs it), so its card goes
        // at once, and a later look at the chat on this device does not bring it back before the hub's copy does.
        pending = nil
        store.current?.pending_action = nil
        let spoken = voiceTurn
        voiceTurn = false
        run(ChatRequest(session_id: store.current!.session_id, message: text, images: b64.isEmpty ? nil : b64, allow_cloud: allowCloud), spoken: spoken)
    }

    private func approve(_ a: PendingAction) {
        // The thumb reaches the top a moment before this: a message sent in that moment has set the command aside.
        guard let id = sessionId, pending?.id == a.id, !busy else { return }
        store.appendLocal(AIStoredMessage(role: .user, content: "Yes, run it.", approval: .init(action_id: a.id, host: a.host, command: a.command, status: "running", exit_code: nil)))
        run(ChatRequest(session_id: id, message: nil, approve_action_id: a.id, allow_cloud: allowCloud))
    }

    /// The answer to the assistant's photo request: the newest photos on Send, none otherwise.
    private func answerPhotos(send: Bool) {
        guard let r = photoAsk, let client = photoClient else { return }
        photoAsk = nil
        photoClient = nil
        toolStatus = send ? "Reading your recent photos" : nil
        Task {
            var photos: [DevicePhoto] = []
            #if os(iOS)
            if send { photos = await PhoneLibrary.newest(count: r.count, sinceDays: r.since_days) }
            #endif
            try? await client.sendPhotos(requestId: r.id, photos: photos)
        }
    }

    /// One streamed turn. The hub stores both sides; afterwards the chat is reloaded from it.
    private func run(_ req: ChatRequest, spoken: Bool = false) {
        guard let client = engine.client else { error = "Hub not configured."; return }
        var req = req
        #if os(iOS)
        // With full photo library access on, the assistant may ask this iPhone for recent photos.
        if PhoneLibrary.available { req.device = DeviceCaps(photos: true) }
        #endif
        busy = true
        busySince = Date()
        error = nil
        streaming = ""
        toolStatus = nil
        pending = nil
        // The chat as the hub will hold it once this turn is stored (the user's turn is already shown).
        let sentCount = store.current?.messages.count ?? 0
        Task {
            var done: ChatResponse?
            var failed: String?
            var hubHasTurn = false
            do {
                for try await ev in try client.chatStream(req) {
                    switch ev {
                    case .token(let t): streaming += t
                    case .done(let d): done = d
                    case .failed(let m): failed = m
                    case .tool(let a): toolStatus = ToolAction.label(a.tool) + (a.ok ? "" : " (failed)")
                    case .status(let s): toolStatus = s
                    case .approval(let a): pending = a
                    case .photosRequest(let r):
                        // Asked first: one tap sends them, anything else sends none.
                        toolStatus = "Waiting for you to send photos"
                        photoClient = client
                        photoAsk = r
                    }
                }
            } catch {
                // The connection dropped (the phone locked, the network changed). If the hub already has this turn it is
                // still answering or has answered, so it is not sent twice: reloading shows the reply or the indicator.
                if let s = try? await client.aiSession(req.session_id), s.messages.count >= sentCount {
                    hubHasTurn = true
                } else {
                    do { done = try await client.chat(req) } catch { failed = (error as? HubError)?.errorDescription ?? error.localizedDescription }
                }
            }
            if done == nil && streaming.isEmpty && failed == nil && !hubHasTurn { failed = "No reply came back from the hub. Try again." }
            if let f = failed, done == nil { self.error = f }
            if let p = done?.pending_action { pending = p }
            await store.open(req.session_id, client: client)
            if done == nil, !hubHasTurn, !streaming.isEmpty { store.appendLocal(AIStoredMessage(role: .assistant, content: streaming)) }
            // A dictated message gets its answer spoken, keyed to the reply's bubble so it shows Stop.
            if spoken, speakVoiceReplies, let msgs = store.current?.messages, let i = msgs.lastIndex(where: { $0.role == .assistant }) {
                let reply = done?.reply ?? (streaming.isEmpty ? msgs[i].content : streaming)
                speaker.speak(engine.styled(reply), id: "\(req.session_id):\(i)")
            }
            streaming = ""
            toolStatus = nil
            busy = false
            await store.refresh(client)
            Task { await engine.sync() }
        }
    }
}

/// Shown from the moment a message is sent until the reply is stored, so a slow model or a long tool call never
/// looks like nothing is happening. The seconds keep counting even while the hub sends nothing.
struct WorkingIndicator: View {
    var status: String
    var since: Date

    var body: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            TimelineView(.periodic(from: since, by: 1)) { ctx in
                Text("\(status), \(max(0, Int(ctx.date.timeIntervalSince(since)))) s").monospacedDigit()
            }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.quaternary.opacity(0.5), in: Capsule())
        .accessibilityElement(children: .combine)
    }
}

/// The chats as rows, newest first, conversations before each capture's filing chat. A click opens one; erasing one
/// is a swipe or its right-click menu, and asks first. In the Chats sheet, and in a wide window the column beside the
/// conversation.
struct ChatRows: View {
    @ObservedObject var store: ChatStore
    var currentId: String?
    var onOpen: (String) -> Void
    var onErase: (String) -> Void
    @State private var eraseTarget: AISessionItem?

    private func chatRow(_ s: AISessionItem) -> some View {
        Button { onOpen(s.session_id) } label: { row(s) }
            .buttonStyle(.plain)
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button { eraseTarget = s } label: { Label("Erase", systemImage: "trash") }.tint(.red)
            }
            .contextMenu {
                Button(role: .destructive) { eraseTarget = s } label: { Label("Erase chat", systemImage: "trash") }
            }
    }

    var body: some View {
        List {
            if store.items.isEmpty { Text("No chats yet.").foregroundStyle(.secondary) }
            // Conversations first; each capture's filing chat under its own heading, so they do not crowd them out.
            ForEach(store.items.filter { !$0.session_id.hasPrefix("capture-") }) { s in chatRow(s) }
            let captures = store.items.filter { $0.session_id.hasPrefix("capture-") }
            if !captures.isEmpty {
                SwiftUI.Section("Captures") { ForEach(captures) { s in chatRow(s) } }
            }
        }
        .confirmationDialog("Erase this chat?", isPresented: Binding(get: { eraseTarget != nil }, set: { if !$0 { eraseTarget = nil } }),
                            titleVisibility: .visible, presenting: eraseTarget) { s in
            Button("Erase \u{201C}\(s.title)\u{201D}", role: .destructive) { onErase(s.session_id) }
        } message: { _ in Text("It is erased on every device and cannot be undone.") }
    }

    private func row(_ s: AISessionItem) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                // Under Captures the heading already says so.
                Text(s.session_id.hasPrefix("capture-") && s.title.hasPrefix("Capture: ") ? String(s.title.dropFirst(9)) : s.title).lineLimit(1)
                Text(Self.when(s.last_at)).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if s.session_id == currentId { Image(systemName: "checkmark").foregroundStyle(.tint).accessibilityLabel("Open now") }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    private static func when(_ iso: String) -> String {
        guard let d = AssistantView.date(iso) else { return "" }
        return d.formatted(.relative(presentation: .named))
    }
}

/// Every chat, newest first. Erasing one is a swipe or a long press on its own row. Erasing all of them sits two
/// menus deep under the ellipsis and asks again, so it is never one slip away from erasing a single chat.
struct ChatListSheet: View {
    @ObservedObject var store: ChatStore
    var currentId: String?
    var onOpen: (String) -> Void
    var onNew: () -> Void
    var onErase: (String) -> Void
    var onEraseAll: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmAll = false

    /// "the 1 chat" or "all 5 chats".
    private var count: String { store.items.count == 1 ? "the 1 chat" : "all \(store.items.count) chats" }

    var body: some View {
        NavigationStack {
            ChatRows(store: store, currentId: currentId, onOpen: { onOpen($0); dismiss() }, onErase: onErase)
            .navigationTitle("Chats")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Button { onNew(); dismiss() } label: { Label("New chat", systemImage: "square.and.pencil") }
                }
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Menu {
                            Button(role: .destructive) { confirmAll = true } label: {
                                Label("Erase \(count)", systemImage: "trash.slash")
                            }
                        } label: { Label("Erase all chats", systemImage: "trash.slash") }
                    } label: { Label("More", systemImage: "ellipsis.circle") }
                    .disabled(store.items.isEmpty)
                }
            }
            .confirmationDialog("Erase \(count)?", isPresented: $confirmAll, titleVisibility: .visible) {
                Button("Erase all chats", role: .destructive) { onEraseAll(); dismiss() }
            } message: {
                Text("Every chat on every device, with its images, command output and troubleshooting ledgers. Saved facts, fix notes and the change journal stay. It cannot be undone.")
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 480)
        #endif
    }
}

private struct ChatTurnWidthKey: EnvironmentKey { static let defaultValue: CGFloat? = nil }

extension EnvironmentValues {
    /// The widest a chat turn gets, set in a wide window so a long reply keeps a readable line; nil leaves a turn as
    /// wide as the conversation.
    var chatTurnWidth: CGFloat? {
        get { self[ChatTurnWidthKey.self] }
        set { self[ChatTurnWidthKey.self] = newValue }
    }
}

/// One chat turn: text, attached images, the command it proposed or approved, and what changed.
struct ChatBubble: View {
    var message: AIStoredMessage
    var styled: (String) -> String
    /// Set for stored replies: they get a button that reads them aloud.
    var speakId: String? = nil
    @ObservedObject private var speaker = ReplySpeaker.shared
    @Environment(\.chatTurnWidth) private var turnWidth

    var body: some View {
        VStack(alignment: message.role == .user ? .trailing : .leading, spacing: 4) {
            if !message.content.isEmpty {
                Group {
                    // Replies are markdown (bold, lists, commands in code blocks); shown as plain text the markers showed.
                    if message.role == .user { Text(message.content).textSelection(.enabled) } else { ReplyMarkdown(text: styled(message.content)) }
                }
                .font(.body)
                .padding(12)
                .background(message.role == .user ? AnyShapeStyle(.tint.opacity(0.2)) : AnyShapeStyle(Color.secondary.opacity(0.12)), in: RoundedRectangle(cornerRadius: 12))
            }
            if let ids = message.images, !ids.isEmpty {
                HStack {
                    // Made by the assistant (generate_image): large, with Share; the owner's own attachments stay small.
                    ForEach(ids, id: \.self) { id in
                        if message.role == .assistant {
                            VStack(alignment: .trailing) { HubImageView(id: id).frame(maxWidth: 360, maxHeight: 360); ImageShareButton(id: id).font(.caption).buttonStyle(.borderless) }
                        } else { HubImageView(id: id).frame(maxWidth: 200, maxHeight: 200) }
                    }
                }
            }
            if let a = message.approval {
                Label("\(message.role == .user ? "Approved" : "Proposed") on \(a.host): \(a.command)\(a.status.map { $0 == "pending" ? "" : " (\($0)\(a.exit_code.map { ", exit \($0)" } ?? ""))" } ?? "")",
                      systemImage: message.role == .user ? "checkmark.shield" : "terminal")
                    .font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(3)
            }
            // A mail the assistant wrote for the owner to send: its card, with Send, Edit and Cancel.
            if message.role == .assistant, let p = message.mail_proposal { MailProposalCard(p: p).frame(maxWidth: 560, alignment: .leading) }
            if let id = speakId, message.role == .assistant, !message.content.isEmpty {
                let reading = speaker.speakingId == id
                Button { speaker.toggle(styled(message.content), id: id) } label: {
                    Label(reading ? "Stop reading" : "Read aloud", systemImage: reading ? "stop.fill" : "speaker.wave.2")
                }
                .font(.caption)
                .buttonStyle(.borderless)
            }
            if let acts = message.actions?.filter(\.writes), !acts.isEmpty {
                Label(acts.map { ToolAction.label($0.tool) + ($0.ok ? "" : " failed") }.joined(separator: ", "), systemImage: "checkmark.circle")
                    .font(.caption).foregroundStyle(acts.allSatisfy(\.ok) ? StatusStyle.okText : StatusStyle.warnText)
            }
        }
        .frame(maxWidth: turnWidth, alignment: message.role == .user ? .trailing : .leading)
        .frame(maxWidth: .infinity, alignment: message.role == .user ? .trailing : .leading)
    }
}

/// A host command the assistant wants to run. Nothing runs until the thumb is slid up (or the owner answers with a
/// yes). There is no Cancel: any other reply sets the command aside on the hub.
struct ApprovalCard: View {
    var action: PendingAction
    var onRun: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Waiting for your OK on \(action.host)\(action.purpose.map { ": \($0)" } ?? "")").font(.caption).foregroundStyle(.secondary)
            Text(action.command).font(.callout.monospaced()).textSelection(.enabled)
                .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            if let p = action.preflight {
                VStack(alignment: .leading, spacing: 2) { Text(p.backup); Text(p.verify); Text(p.rollback) }.font(.caption).foregroundStyle(.warnText)
            }
            // Its own state for each command, so a slide on one never carries over to the next.
            SlideToRun(danger: action.risk == "high", onRun: onRun)
                .id(action.id)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(12)
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(action.risk == "high" ? StatusStyle.danger : StatusStyle.warn, lineWidth: 1.5))
    }
}

/// Approving a command: a thumb slid up a short track. A slide that stops short of the top springs back, so a brush
/// while scrolling runs nothing. Once it reaches the top the thumb stays there and the words say it is running.
/// VoiceOver reads it as one control with a Run action (swiping up does it too); on the Mac the up arrow runs it when
/// it has keyboard focus, never Return.
struct SlideToRun: View {
    /// A high risk command: the thumb and its track in the danger color, as the card's border is.
    var danger = false
    var onRun: () -> Void
    @State private var ran = false
    /// How far the thumb is up its track while a finger or the mouse moves it, 0 to `travel`. Back to 0 with a spring
    /// when the slide ends short or is taken over (a scroll can cancel it, and then no end is reported).
    @GestureState(reset: { _, t in t.animation = SlideToRun.springBack }) private var lift: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let trackWidth: CGFloat = 64
    static let trackHeight: CGFloat = 136
    static let knob: CGFloat = 52
    static let inset = (trackWidth - knob) / 2
    /// How far the thumb moves from the bottom of the track to the top.
    static let travel = trackHeight - knob - 2 * inset
    /// Let go above this share of the travel and the command runs.
    static let runsAt: CGFloat = 0.85

    /// The thumb's way back down: a spring, or none with Reduce Motion. Read from the system, as a gesture's reset
    /// is set up before the view has its environment.
    static var springBack: Animation? {
        #if os(iOS)
        let calm = UIAccessibility.isReduceMotionEnabled
        #else
        let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        #endif
        return calm ? nil : .spring(response: 0.35, dampingFraction: 0.6)
    }

    private var shown: CGFloat { ran ? Self.travel : lift }
    private var fill: AnyShapeStyle { danger ? AnyShapeStyle(StatusStyle.danger) : AnyShapeStyle(.tint) }
    private var onFill: AnyShapeStyle { danger ? AnyShapeStyle(StatusStyle(tone: .danger, use: .on)) : AnyShapeStyle(.onAccent) }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .trailing, spacing: 4) {
                Text(ran ? "Running\u{2026}" : "Slide up to run").font(.subheadline.weight(.semibold))
                // In the text color, not the lighter gray: it is the only way to say no.
                if !ran { Text("Or type a reply to skip it.").font(.footnote) }
            }
            .multilineTextAlignment(.trailing)
            .fixedSize(horizontal: false, vertical: true)
            track
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Slide up to run this command")
        .accessibilityValue(ran ? "Running" : "")
        .accessibilityHint(ran ? "" : "Or type a reply to skip it.")
        .accessibilityAction(named: "Run") { run() }
        .accessibilityAdjustableAction { if $0 == .increment { run() } }
        #if os(iOS)
        .sensoryFeedback(.success, trigger: ran) { _, now in now }
        #endif
    }

    private var track: some View {
        ZStack(alignment: .bottom) {
            Capsule().fill(Color.secondary.opacity(0.15))
            Capsule().strokeBorder(Color.secondary.opacity(0.35), lineWidth: 1)
            // The track fills behind the thumb as it rises.
            Capsule().fill(fill.opacity(0.3))
                .frame(height: Self.knob + 2 * Self.inset + shown)
            Image(systemName: "chevron.up")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.secondary)
                .frame(maxHeight: .infinity, alignment: .top)
                .padding(.top, 12)
                .opacity(ran ? 0 : 1 - Double(lift / Self.travel))
            Circle().fill(fill)
                .frame(width: Self.knob, height: Self.knob)
                .overlay(Image(systemName: "hand.thumbsup.fill").font(.system(size: 22, weight: .semibold)).foregroundStyle(onFill))
                .shadow(color: .black.opacity(0.2), radius: 2, y: 1)
                .padding(.bottom, Self.inset)
                .offset(y: -shown)
                .gesture(slide)
        }
        .frame(width: Self.trackWidth, height: Self.trackHeight)
        .allowsHitTesting(!ran)
        #if os(macOS)
        // Reached with Tab when the Mac's keyboard navigation is on, as buttons are; the up arrow runs it.
        .contentShape(.focusEffect, Capsule())
        .focusable(!ran, interactions: .activate)
        .onMoveCommand { if $0 == .up { run() } }
        #endif
    }

    /// Starts at the first touch, so the conversation does not scroll under a finger that is moving the thumb.
    private var slide: some Gesture {
        DragGesture(minimumDistance: 0)
            .updating($lift) { v, lift, _ in lift = Self.lift(v) }
            .onEnded { v in if Self.lift(v) >= Self.travel * Self.runsAt { run() } }
    }

    private static func lift(_ v: DragGesture.Value) -> CGFloat { min(max(-v.translation.height, 0), travel) }

    private func run() {
        guard !ran else { return }
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { ran = true }
        // The thumb is seen at the top, with Running, before the card makes way for the command's progress.
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            onRun()
        }
    }
}

/// An image stored with a chat, fetched from the hub (it needs the hub token, so no plain URL).
struct HubImageView: View {
    @EnvironmentObject var engine: SyncEngine
    var id: String
    @State private var data: Data?
    @State private var zoomed = false

    var body: some View {
        Group {
            if let d = data {
                ImageFromData(data: d).clipShape(RoundedRectangle(cornerRadius: 8))
                    .onTapGesture { zoomed = true }
                    .accessibilityAddTraits(.isButton)
                    .accessibilityHint("Opens it full screen")
            } else { RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.15)).frame(width: 80, height: 80).overlay(Image(systemName: "photo")) }
        }
        .task(id: id) { data = await HubImageCache.shared.data(id, client: engine.client) }
        #if os(iOS)
        .fullScreenCover(isPresented: $zoomed) { ChatImageZoom(id: id, data: data) }
        #else
        .sheet(isPresented: $zoomed) { ChatImageZoom(id: id, data: data).frame(minWidth: 700, minHeight: 560) }
        #endif
    }
}

/// A chat picture full screen with zoom and Share.
struct ChatImageZoom: View {
    @Environment(\.dismiss) private var dismiss
    var id: String
    var data: Data?
    var body: some View {
        NavigationStack {
            ZoomableImage(data: data)
                .background(Color.black)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                    ToolbarItem(placement: .primaryAction) { ImageShareButton(id: id) }
                }
        }
    }
}

struct ImageFromData: View {
    var data: Data
    var body: some View {
        #if os(macOS)
        if let img = NSImage(data: data) { Image(nsImage: img).resizable().scaledToFit() } else { Image(systemName: "photo") }
        #else
        if let img = UIImage(data: data) { Image(uiImage: img).resizable().scaledToFit() } else { Image(systemName: "photo") }
        #endif
    }
}

/// Already-tried ledger for a troubleshooting chat.
struct LedgerPanel: View {
    @EnvironmentObject var engine: SyncEngine
    var sessionId: String

    var body: some View {
        let ledger = engine.ledger(for: sessionId)?.decoded(LedgerFields.self)
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Ledger").font(.headline)
                if let l = ledger {
                    Text(l.topic).font(.subheadline.weight(.semibold))
                    group("Tried", l.tried?.map { "\($0.what): \($0.result)" } ?? [])
                    group("Ruled out", l.ruled_out ?? [])
                    group("Confirmed", l.confirmed ?? [])
                    Text(l.open ?? true ? "Open" : "Closed").font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("No ledger yet. The hub opens one when a chat turns into troubleshooting.").font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding()
        }
    }

    @ViewBuilder
    private func group(_ title: String, _ items: [String]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                ForEach(items, id: \.self) { Text(StyleGuard.dashes($0)).font(.caption) }
            }
        }
    }
}

/// An assistant reply as formatted text: paragraphs with bold, italics, inline code and links; headings; bullet and
/// numbered lists; code blocks in a monospaced box with Copy.
struct ReplyMarkdown: View {
    var text: String

    private func inline(_ s: String) -> Text {
        if let a = try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) { return Text(a) }
        return Text(s)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(ReplyBlocks.parse(text).enumerated()), id: \.offset) { _, b in
                switch b {
                case .heading(let s): inline(s).font(.headline).padding(.top, 2)
                case .bullet(let s, let indent):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("\u{2022}").foregroundStyle(.secondary)
                        inline(s)
                    }
                    .padding(.leading, CGFloat(indent) * 14)
                case .numbered(let s, let label):
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(label).monospacedDigit().foregroundStyle(.secondary)
                        inline(s)
                    }
                case .text(let s): inline(s)
                case .code(let s):
                    VStack(alignment: .trailing, spacing: 2) {
                        Text(s).font(.system(.callout, design: .monospaced))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(8)
                            .background(Color.secondary.opacity(0.15), in: RoundedRectangle(cornerRadius: 8))
                        Button("Copy") { MakingClipboard.copy(s) }.font(.caption).buttonStyle(.borderless)
                    }
                case .gap: Color.clear.frame(height: 4)
                }
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
