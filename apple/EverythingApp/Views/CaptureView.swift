import SwiftUI
import PhotosUI
import EACore

/// Capture: text, tap-to-talk dictation that waits and never auto-submits, optional photo. With Song ideas on, Hum Song
/// sends a hummed, sung, tapped or beatboxed take straight to Song ideas, heard as a melody and as a rhythm. With Places
/// on, Location says where the capture was made (CapturePlaces.swift).
struct CaptureView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: SyncEngine
    @StateObject private var dictation = DictationController()
    @StateObject private var hum = HumRecorder()
    @State private var humSending = false
    /// Where the last hum went, said under the buttons; tapping it opens the idea.
    @State private var humMessage: String?
    @State private var humIdeaId: String?
    @State private var humError: String?
    /// A take the hub did not get, kept so it can be sent again.
    @State private var humUnsent: HumTake?
    @State private var text = ""
    @State private var photoItem: PhotosPickerItem?
    @State private var attachment: Attachment?
    /// Set when dictation put text in the field, so the capture is tagged as voice.
    @State private var usedVoice = false
    @State private var saving = false
    @State private var message: String?
    /// The capture whose filing the message reports; tapping the message opens it and where it went.
    @State private var lastCaptureId: String?
    @FocusState private var focused: Bool
    /// Location and Use Phone Location (Places).
    @StateObject private var placeState = CapturePlaceState()
    @State private var addingPlace = false
    @State private var editingPlaces = false

    private var suggestion: SuggestedKind { Classifier.classify(text).kind }

    /// What was captured today on any device, newest first: a wide window lists it beside the box.
    private var capturedToday: [Entity] {
        let start = Calendar.current.startOfDay(for: Date())
        return engine.list(.capture)
            .filter { (ISO.date($0.created_at) ?? .distantPast) >= start }
            .sorted { $0.created_at > $1.created_at }
    }

    /// While dictating, the words are not in the box yet: Save takes them too.
    private var canSave: Bool { !saving && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || dictation.listening) }

    var body: some View {
        // As in Drafts and Notes: the box takes the height the screen has, and the photo, voice and Save buttons sit in
        // one row right under it. With the keyboard up the box shrinks and the row rides just above the keyboard,
        // where the thumb is. Save used to be a wide pill on a band of its own color, far from the words.
        // A wide window: the column keeps a width of 760 points and what was captured today is listed beside it with
        // where each capture went, as the web app does.
        WideReader { wide in
            VStack(alignment: .leading, spacing: 12) {
                StatusBanner()
                // One arrangement for both widths, so the box keeps its words and its cursor when the window is
                // dragged across the width where the layout changes.
                let columns = wide ? AnyLayout(HStackLayout(alignment: .top, spacing: 22)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
                columns {
                    form.frame(maxWidth: wide ? 760 : .infinity, maxHeight: .infinity, alignment: .topLeading)
                    if wide { ScrollView { today } }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding()
        }
        .navigationTitle("Capture")
        .onAppear { consumePrefill(); focusOnOpen() }
        .onChange(of: model.captureRequested) { _, _ in consumePrefill() }
        .onChange(of: photoItem) { _, item in loadPhoto(item) }
        // Read only: the first tap on the mic asks (release rule 2), never the screen appearing.
        .onAppear { dictation.refreshAuthorization() }
        .onChange(of: hum.finished) { _, take in
            guard let take else { return }
            hum.finished = nil
            Task { await sendHum(take) }
        }
        #if DEBUG
        .onReceive(NotificationCenter.default.publisher(for: .debugPressMic)) { _ in if !hum.recording { tapTalk() } }
        // The sample places are put in after Capture first appears, and Capture may be shown afresh meanwhile (which
        // turns the switch off): for the first 10 seconds the switch is put back on whenever Places is on and it is off.
        .task {
            guard PlacesDebug.exactOnOpen else { return }
            for _ in 0..<100 {
                if model.isOn(.places), !placeState.exactOn { placeState.debugFound(PlacesDebug.spot) }
                try? await Task.sleep(nanoseconds: 100_000_000)
            }
        }
        #endif
        .onDisappear {
            // Leaving while dictating used to stop without placing the words, and the next start cleared them.
            if dictation.listening { dictation.stop(); placeTranscript() }
            hum.cancel()
            // Use Phone Location is never left on: Capture opens with it off.
            placeState.reset()
        }
        .sheet(isPresented: $addingPlace) {
            PlaceEditor(place: nil) { id in placeState.pick(id) }
        }
        .sheet(isPresented: $editingPlaces) {
            NavigationStack { PlacesSettingsView(showsDone: true) }
                #if os(macOS)
                .frame(minWidth: 440, minHeight: 480)
                #endif
        }
    }

    /// Beside the box in a wide window: today's captures, newest first, each with its time and where it went. A
    /// click opens the capture; the right-click menu opens the chat that filed it, to say what it got wrong.
    private var today: some View {
        let list = capturedToday
        return WideSection(list.isEmpty ? "Captured today" : "Captured today, \(list.count)") {
            VStack(alignment: .leading, spacing: 10) {
                if list.isEmpty {
                    Text("Nothing captured today yet. What you save shows here with where it was filed.")
                        .foregroundStyle(.secondary)
                }
                ForEach(list) { cap in
                    Button { model.open(itemId: cap.id) } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(StyleGuard.dashes(cap.str("text"))).lineLimit(3).multilineTextAlignment(.leading)
                            Text("\(dateLabel(cap.created_at))  ·  \(CaptureFiling.line(cap))")
                                .font(.caption).foregroundStyle(.secondary).lineLimit(2).multilineTextAlignment(.leading)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        if let thread = cap.string("thread") {
                            Button("Fix the filing", systemImage: "bubble.left.and.text.bubble.right") { model.openChat(thread) }
                        }
                    }
                }
            }
            // As tall as its lines: a card otherwise fills the height the box gives the row.
            .gridCard().fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: 640, alignment: .leading)
    }

    /// The box, what the last save said, and the row of buttons under it.
    private var form: some View {
        VStack(alignment: .leading, spacing: 10) {
            box
            if !text.isEmpty || attachment != nil {
                HStack(spacing: 8) {
                    if !text.isEmpty {
                        Text(suggestion == .none ? "Will be sorted later" : "Looks like a \(suggestion.rawValue)")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    if let a = attachment {
                        Label(a.name, systemImage: "photo").font(.footnote).lineLimit(1)
                        Button { attachment = nil; photoItem = nil } label: { Image(systemName: "xmark.circle") }.buttonStyle(.borderless)
                            .accessibilityLabel("Remove photo")
                    }
                }
            }
            if dictation.listening, !dictation.transcript.isEmpty {
                Text(dictation.transcript).font(.body).foregroundStyle(.secondary).lineLimit(3)
            }
            if hum.recording {
                HumRecordingPanel(recorder: hum)
                Text(Hum.hint).font(.footnote).foregroundStyle(.secondary)
            }
            humStatus
            if model.isOn(.places) { ExactLocationStatus(state: placeState) }

            if let p = dictation.refused { PermissionOffNote(permission: p) }
            else if let e = dictation.error { Text(e).font(.footnote).foregroundStyle(.dangerText) }
            if let n = dictation.notice { Text(n).font(.footnote).foregroundStyle(.warnText) }
            if let m = message {
                if let id = lastCaptureId, m.hasPrefix("Filed:") {
                    Button { model.open(itemId: id) } label: {
                        Label(m, systemImage: "arrow.up.forward.square").font(.subheadline).multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.borderless)
                    // The chat that filed it: tell the assistant what it got wrong there.
                    if let thread = engine.get(id)?.string("thread") {
                        Button("Fix the filing", systemImage: "bubble.left.and.text.bubble.right") { model.openChat(thread) }
                            .font(.subheadline).buttonStyle(.borderless)
                    }
                } else {
                    Text(m).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            actions
        }
    }

    /// The words: as tall as the room left, so a long thought stays in sight while it is written.
    private var box: some View {
        TextEditor(text: $text)
            .focused($focused)
            .font(.title3)
            .scrollContentBackground(.hidden)
            .padding(8)
            .frame(minHeight: 120, maxHeight: .infinity)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
            .overlay(alignment: .topLeading) {
                if text.isEmpty {
                    Text(dictation.listening ? "Listening. Tap Stop when you are done." : "What is on your mind")
                        .font(.title3).foregroundStyle(.secondary)
                        #if os(macOS)
                        .padding(.horizontal, 13).padding(.vertical, 8)
                        #else
                        .padding(.horizontal, 13).padding(.vertical, 16)
                        #endif
                        .allowsHitTesting(false)
                }
            }
            .accessibilityLabel("What is on your mind")
    }

    /// With Places on, Location on a line of its own (it opens in place to the places and the switch). Under it photo,
    /// dictation and Hum Song as small buttons on the left, Save on the right; where that row is too narrow for their
    /// names, the buttons show their symbols alone.
    private var actions: some View {
        VStack(alignment: .leading, spacing: 10) {
            if model.isOn(.places) { placeTools }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { tools(labeled: true); Spacer(minLength: 8); saveButton }
                HStack(spacing: 8) { tools(labeled: false); Spacer(minLength: 8); saveButton }
            }
        }
    }

    private var saveButton: some View {
        Button { save() } label: { Text("Save").fontWeight(.semibold).padding(.horizontal, 8) }
            .buttonStyle(.themedProminent)
            .controlSize(.large)
            .disabled(!canSave)
            .keyboardShortcut(.return, modifiers: .command)
            .accessibilityHint("Writes it in today's diary, and the assistant files it")
    }

    private func tools(labeled: Bool) -> some View {
        HStack(spacing: 8) {
            PhotosPicker(selection: $photoItem, matching: .images) { Label("Photo", systemImage: "photo") }
                .modifier(ToolButton(labeled: labeled))
            // Voice off (Settings, Modules): no microphone button for dictation.
            if model.isOn(.voice) { talk.modifier(ToolButton(labeled: labeled, tint: dictation.listening ? .red : nil)) }
            if model.isOn(.music) { humButton.modifier(ToolButton(labeled: labeled, tint: hum.recording ? .red : nil)) }
        }
        .fixedSize()
    }

    /// Location: one line with the place the capture goes with, opening to the places and Use Phone Location.
    private var placeTools: some View {
        CaptureLocationSection(state: placeState, onAdd: { addingPlace = true }, onEdit: { editingPlaces = true })
    }

    /// Tap to start, tap to stop: no holding and no time limit, so a long thought is not cut off.
    private var talk: some View {
        Button { tapTalk() } label: {
            Label(dictation.listening ? "Stop" : "Dictate", systemImage: dictation.listening ? "stop.circle.fill" : "mic")
        }
        .disabled(hum.recording)
        .accessibilityLabel(dictation.listening ? "Stop dictation" : "Start dictation")
        // Not disabled once the microphone is turned down: a tap says why again, with the way to the system's settings
        // under it (a greyed button explained nothing).
    }

    /// Tap to record, tap again (or Stop) to send it to Song ideas. The microphone is shared, so dictation stops first.
    private var humButton: some View {
        Button {
            if hum.recording {
                hum.stop()
            } else {
                if dictation.listening { dictation.stop(); placeTranscript() }
                focused = false
                Task { await hum.start() }
            }
        } label: {
            Label {
                Text(hum.recording ? "Stop" : Hum.buttonTitle)
            } icon: {
                if humSending {
                    ProgressView().controlSize(.small)
                } else if hum.recording {
                    Image(systemName: "stop.circle.fill")
                } else {
                    HumSongGlyph().frame(width: 18, height: 18)
                }
            }
        }
        .disabled(humSending)
        .accessibilityLabel(hum.recording ? "Stop and send the hum to Song ideas" : "Hum Song: hum, sing, tap or beatbox for Song ideas")
    }

    @ViewBuilder private var humStatus: some View {
        if hum.micRefused {
            PermissionOffNote(permission: .microphone)
        } else if let e = hum.error ?? humError {
            Text(e).font(.footnote).foregroundStyle(.dangerText)
        }
        if let take = humUnsent, !hum.recording, !humSending {
            HStack {
                Button("Send the hum again") { Task { await sendHum(take) } }.buttonStyle(.bordered)
                Spacer()
                Button("Discard", role: .destructive) {
                    try? FileManager.default.removeItem(at: take.url)
                    humUnsent = nil
                    humError = nil
                }
                .buttonStyle(.borderless)
            }
            .font(.subheadline)
        }
        if let m = humMessage {
            if let id = humIdeaId {
                Button { model.open(itemId: id) } label: {
                    Label(m, systemImage: "music.note").font(.subheadline).multilineTextAlignment(.leading)
                }
                .buttonStyle(.borderless)
            } else {
                Text(m).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }

    /// Sends the take with `from=capture` (the hub adds a diary line) and says where it went, staying on Capture.
    /// Once the hub has heard it, the line names it the way Song ideas does.
    private func sendHum(_ take: HumTake) async {
        humSending = true
        humError = nil
        humMessage = nil
        humIdeaId = nil
        do {
            let e = try await Hum.send(take, bpm: nil, fromCapture: true, engine: engine)
            humSending = false
            humUnsent = nil
            humIdeaId = e.id
            let first = "\(e.humMidi?.kindName ?? HumMidi(state: .listening).kindName): in Song ideas"
            humMessage = first
            for _ in 0..<60 {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard humIdeaId == e.id, let now = engine.get(e.id), let m = now.humMidi else { return }
                if m.state == .done { humMessage = "\(StyleGuard.dashes(now.str("title"))): in Song ideas"; return }
                if m.state == .failed { humMessage = "\(first). \(Hum.sentence(m.error) ?? "The hub could not hear it.")"; return }
            }
        } catch {
            humSending = false
            humUnsent = take
            humError = "The hum was not sent. \(Making.message(error))"
        }
    }

    /// Tap to dictate, tap again to stop and place the words.
    private func tapTalk() {
        if dictation.listening {
            dictation.stop()
            placeTranscript()
        } else {
            focused = false
            Task { await dictation.startAsking() }
        }
    }

    private func placeTranscript() {
        Task { @MainActor in await placeWords() }
    }

    /// The last words arrive just after stopping: they are placed once they are in.
    private func placeWords() async {
        await dictation.finished()
        let t = dictation.transcript.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty else { return }
        text = text.isEmpty ? t : text + (text.hasSuffix(" ") || text.hasSuffix("\n") ? "" : " ") + t
        usedVoice = true
        dictation.transcript = ""
    }

    private func consumePrefill() {
        guard model.captureRequested else { return }
        if !model.capturePrefill.isEmpty { text = model.capturePrefill }
        model.capturePrefill = ""
        model.captureRequested = false
        focused = true
    }

    /// The cursor waits in the box when Capture opens, as in Drafts and Notes, so typing can start at once. On an
    /// iPhone or iPad not when the app itself opened on Capture: the keyboard would cover the screen before anyone
    /// touched it. A capture asked for (a link, the Watch, a shortcut) still raises it, in consumePrefill.
    private func focusOnOpen() {
        #if os(iOS)
        guard Date().timeIntervalSince(model.launchedAt) > 3 else { return }
        #endif
        // A moment after appearing: focus set while the screen is still being laid out is dropped.
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 250_000_000)
            focused = true
        }
    }

    private func loadPhoto(_ item: PhotosPickerItem?) {
        guard let item = item else { return }
        Task {
            guard let data = try? await item.loadTransferable(type: Data.self) else { return }
            guard let jpeg = ImageShrinker.jpeg(from: data) else { message = "Could not shrink that image under 2 MB"; return }
            attachment = Attachment(name: "photo-\(Int(Date().timeIntervalSince1970)).jpg", mime: "image/jpeg", bytes_b64: jpeg.base64EncodedString())
        }
    }

    /// Every capture is sorted: into the day's diary, then filed by the assistant. Nothing waits to be sorted by hand.
    private func save() {
        guard !saving else { return }
        if dictation.listening {
            // One tap while dictating: listening ends, its last words join the text, and the whole text is saved. It
            // took a second tap.
            dictation.stop()
            saving = true
            Task { @MainActor in
                await placeWords()
                saving = false
                if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { save() }
            }
            return
        }
        let t = text
        let sentAttachment = attachment
        // Where it was made (Places): the place Location shows, and the spot when the switch is on. A work capture keeps
        // neither, so it waits for no spot.
        let placesOn = model.isOn(.places)
        let placeId = placesOn ? placeState.shownPlace(engine) : nil
        saving = true
        Task {
            var spot: CaptureLocation?
            var missing: String?
            if placesOn, !Places.isWorkCapture(t) { (spot, missing) = await placeState.spotForSave() }
            let e = await engine.capture(t, attachments: sentAttachment.map { [$0] }, source: usedVoice ? .voice : nil, placeId: placeId, location: spot)
            saving = false
            if placesOn, e != nil { placeState.didSave(placeId: placeId, missing: missing) }
            if e != nil {
                // Only what was sent is cleared: words typed or a photo picked while it saved used to be wiped too.
                let (left, sameText) = CaptureDraft.remainder(after: t, now: text)
                text = left
                if sameText { usedVoice = false }
                if attachment == sentAttachment { attachment = nil; photoItem = nil }
                message = engine.status == .online ? "Saved" : "Saved offline; it is sorted when the hub is back"
                // The assistant files what the rules cannot place; say what it did once it is done.
                lastCaptureId = e?.id
                if let id = e?.id, e?.str("filing") == "pending" {
                    message = "Saved to your diary. Filing it now"
                    for _ in 0..<30 {
                        try? await Task.sleep(nanoseconds: 3_000_000_000)
                        if let c = engine.get(id), c.str("filing") != "pending" {
                            message = c.str("filing") == "done" ? "Filed: \(c.str("filed"))" : "Saved to your diary; it will be filed when the assistant is back"
                            break
                        }
                    }
                }
            } else {
                message = "Nothing saved"
            }
        }
    }
}

/// A small button in Capture's row: bordered, its name beside its symbol where there is room and the symbol alone
/// where there is not, red while it is recording.
private struct ToolButton: ViewModifier {
    /// Otherwise the theme's accent, as every other button: on the Mac the system's tint is not the theme's.
    @Environment(\.eaTheme) private var theme
    var labeled: Bool
    var tint: Color? = nil

    func body(content: Content) -> some View {
        Group {
            if labeled { content.labelStyle(.titleAndIcon) } else { content.labelStyle(.iconOnly) }
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
        .tint(tint ?? theme?.accent)
    }
}
