#if os(macOS)
import AppKit
import SwiftUI
import EACore

/// Floating capture panel popped by the global hotkey.
@MainActor
final class QuickCapturePanel {
    static let shared = QuickCapturePanel()
    private var panel: NSPanel?
    /// Location and Use Mac Location (Places). The panel's view lives on between showings, so the switch is
    /// turned off each time it shows: it is never left on.
    let places = CapturePlaceState()

    func toggle() {
        if let p = panel, p.isVisible { p.orderOut(nil); places.reset(); return }
        show()
    }

    func show() {
        places.reset()
        if panel == nil {
            let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 220), styleMask: [.titled, .closable, .nonactivatingPanel, .fullSizeContentView], backing: .buffered, defer: false)
            p.title = "Capture"
            p.titleVisibility = .hidden
            p.titlebarAppearsTransparent = true
            p.level = .floating
            p.isFloatingPanel = true
            p.hidesOnDeactivate = false
            p.isReleasedWhenClosed = false
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            p.contentView = NSHostingView(rootView: QuickCaptureView(places: places, close: { [weak p, weak self] in p?.orderOut(nil); self?.places.reset() })
                .environmentObject(AppModel.shared)
                .environmentObject(AppModel.shared.engine))
            panel = p
        }
        panel?.center()
        NSApp.activate(ignoringOtherApps: true)
        panel?.makeKeyAndOrderFront(nil)
    }
}

struct QuickCaptureView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var engine: SyncEngine
    @ObservedObject var places: CapturePlaceState
    var close: () -> Void
    @Environment(\.openWindow) private var openWindow
    @State private var text = ""
    @State private var message: String?
    /// A capture on its way: a second Return used to send it again.
    @State private var saving = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // The Next line: the task you started, else what is on now or next, else the free time.
            TimelineView(.periodic(from: .now, by: 30)) { ctx in
                Text(StyleGuard.dashes(engine.nextLinePlan(now: ctx.date).words(at: ctx.date).text)).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            }
            TextField("Capture", text: $text, axis: .vertical)
                .font(.title2)
                .textFieldStyle(.roundedBorder)
                .lineLimit(2...5)
                .focused($focused)
                .onSubmit { save() }
            // Where it was made (Places): Location, opening to the places, None and the switch. Add a place is in
            // Edit places, which opens Settings, Places in the main window.
            if model.isOn(.places) {
                CaptureLocationSection(state: places, onAdd: nil, onEdit: {
                    close()
                    model.openSettings(.places)
                    MainWindow.open(openWindow, section: .settings)
                })
                ExactLocationStatus(state: places)
            }
            HStack {
                Text(message ?? engine.statusLabel).font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("Cancel") { close() }.keyboardShortcut(.cancelAction)
                Button("Save") { save() }.keyboardShortcut(.defaultAction).buttonStyle(.themedProminent)
            }
            .disabled(text.trimmingCharacters(in: .whitespaces).isEmpty)
        }
        .padding(20)
        .frame(width: 520)
        .task { await AppModel.shared.ensureStarted(); focused = true }
        .onAppear { focused = true }
    }

    /// Every capture is sorted: into the day's diary, then filed by the assistant.
    private func save() {
        let t = text
        guard !saving, !t.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        let placesOn = model.isOn(.places)
        let placeId = placesOn ? places.shownPlace(engine) : nil
        saving = true
        Task {
            var spot: CaptureLocation?
            var missing: String?
            if placesOn, !Places.isWorkCapture(t) { (spot, missing) = await places.spotForSave() }
            let e = await engine.capture(t, placeId: placeId, location: spot)
            saving = false
            guard e != nil else { message = "Nothing saved"; return }
            if placesOn { places.didSave(placeId: placeId, missing: missing) }
            // Only what was sent is cleared: words typed while it saved used to be wiped too, and the panel stays
            // open for them.
            text = CaptureDraft.remainder(after: t, now: text).text
            message = engine.status == .online ? "Saved" : "Saved offline"
            // A save that went without the spot stays open, so the note under the field can be read.
            guard text.isEmpty, missing == nil else { return }
            try? await Task.sleep(nanoseconds: 400_000_000)
            close()
            message = nil
        }
    }
}
#endif
