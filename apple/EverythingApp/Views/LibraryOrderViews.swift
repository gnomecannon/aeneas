import SwiftUI
import UniformTypeIdentifiers
import EACore
#if os(iOS)
import UIKit
#endif

// Putting the Library's areas in your own order: press and hold an area, then drag it; the others make room as it
// passes, and letting go keeps the order. Each area's menu has Move up and Move down (VoiceOver has them as actions)
// and Reset order. The order is one setting for every device (`library_order` in the feel setting; EACore
// `LibraryOrder.swift`), so the iPhone's Library, the iPad and Mac sidebar and the web all follow it.

/// A drag of an area under way. While it lasts the areas are drawn in `live`, and only the order shown when it ends is
/// saved, so one drag is one change for the hub.
///
/// SwiftUI asks a card for its drag item as soon as a finger touches it (a tap too) and again when the card lifts, and
/// says nothing when a drag ends without a drop. So asking only notes the card (`pick`); the drag counts as begun when
/// it first moves over the Library (`over(_:)`), and it ends on a drop or once it has stayed off the Library a moment.
/// The whole Library is one drop target that finds the card under the finger by the cards' frames: a target per card
/// lost the drag as the cards moved under it.
@MainActor
final class AreaDrag: ObservableObject {
    /// The coordinate space the cards' frames are measured in: the Library's column of cards.
    static let space = "library.areas"

    /// The area being dragged.
    @Published private(set) var dragging: String?
    /// The order a drag shows (the setting's own list, unknown ids kept), nil while none is under way.
    @Published private(set) var live: [String]?
    /// The card a finger last pressed: the one a drag that starts now carries.
    private var picked: String?
    /// The card the drag was last over: the dragged one moves again only over another, so a tall open area it has just
    /// passed does not swap it back while the finger is still on it.
    private var last: String?
    /// Each card's frame in `space`, as last laid out.
    var frames: [String: CGRect] = [:]
    private var leaving: Task<Void, Never>?

    private var saved: [String] { FeelController.shared.settings.library_order ?? [] }

    /// Every area in the order to draw now: a drag's, else the setting's.
    var order: [String] { LibraryOrder.order(live ?? saved) }

    /// A finger is on a card: the item a drag from it carries.
    func pick(_ id: String) -> NSItemProvider {
        if dragging == nil { picked = id }
        return NSItemProvider(object: id as NSString)
    }

    /// Whether a drag over the Library is one of its cards.
    var accepts: Bool { dragging != nil || picked != nil }

    /// The drag is over the Library at `point`: it begins (a light tap as the card lifts), and the card dragged takes the
    /// place of the one under the finger, the areas between moving over one.
    func over(_ point: CGPoint) {
        leaving?.cancel()
        leaving = nil
        if dragging == nil {
            guard let id = picked else { return }
            dragging = id
            last = id
            live = saved
            Self.tap()
        }
        guard let id = dragging, let target = frames.first(where: { $0.value.contains(point) })?.key, target != last else { return }
        last = target
        guard target != id else { return }
        withAnimation(.snappy(duration: 0.22)) { live = LibraryOrder.moved(live ?? saved, id: id, onto: target) }
    }

    /// The drag left the Library: it ends unless it comes back at once (let go outside, or the system ended it).
    func left() {
        leaving?.cancel()
        leaving = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 700_000_000)
            guard !Task.isCancelled else { return }
            self?.end()
        }
    }

    /// Let go: the order shown is kept, as a list being reordered keeps it.
    func end() {
        leaving?.cancel()
        leaving = nil
        picked = nil
        last = nil
        guard dragging != nil else { return }
        if let live, LibraryOrder.order(live) != LibraryOrder.order(saved) { FeelController.shared.setLibraryOrder(live) }
        Self.tap()
        withAnimation(.snappy(duration: 0.2)) {
            dragging = nil
            live = nil
        }
    }

    /// Move up (`delta` -1) or Move down (+1) past the area shown next to it (`shown`, in their order).
    func move(_ id: String, by delta: Int, shown: [String], title: String) {
        guard let target = LibraryOrder.neighbor(shown, of: id, delta: delta) else { return }
        withAnimation(.snappy(duration: 0.22)) { FeelController.shared.setLibraryOrder(LibraryOrder.moved(saved, id: id, onto: target)) }
        AccessibilityNotification.Announcement("\(title) moved \(delta < 0 ? "up" : "down")").post()
    }

    var isDefault: Bool { LibraryOrder.isDefault(saved) }

    func reset() {
        withAnimation(.snappy(duration: 0.22)) { FeelController.shared.setLibraryOrder([]) }
    }

    /// A light tap on the iPhone as an area is picked up and let go.
    private static func tap() {
        #if os(iOS)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        #endif
    }
}

/// The Library as one drop target for its cards (`AreaDrag`).
private struct AreaDrop: DropDelegate {
    let drag: AreaDrag

    func validateDrop(info: DropInfo) -> Bool { MainActor.assumeIsolated { drag.accepts } }
    func dropEntered(info: DropInfo) { MainActor.assumeIsolated { drag.over(info.location) } }
    func dropUpdated(info: DropInfo) -> DropProposal? {
        MainActor.assumeIsolated { drag.over(info.location) }
        return DropProposal(operation: .move)
    }
    func dropExited(info: DropInfo) { MainActor.assumeIsolated { drag.left() } }
    func performDrop(info: DropInfo) -> Bool {
        MainActor.assumeIsolated { drag.end() }
        return true
    }
}

extension View {
    /// An area's card (or its header in the sidebar): pressed and held, it is picked up to be dragged; its menu and
    /// VoiceOver's actions move it up or down past the area shown next to it, or put the default order back. `shown` is
    /// the areas listed, in their order.
    ///
    /// `dragging` false leaves out the drag (the iPad and Mac sidebar: a list takes a drag's drop itself, so an area
    /// dragged there never moved); the menu and the actions stay.
    @ViewBuilder func libraryAreaHandle(_ area: LibraryArea, shown: [String], drag: AreaDrag, dragging: Bool = true) -> some View {
        if dragging {
            opacity(drag.dragging == area.id ? 0.45 : 1)
                .onGeometryChange(for: CGRect.self, of: { $0.frame(in: .named(AreaDrag.space)) }) { drag.frames[area.id] = $0 }
                .onDrag { drag.pick(area.id) }
                .libraryAreaMenu(area, shown: shown, drag: drag)
        } else {
            libraryAreaMenu(area, shown: shown, drag: drag)
        }
    }

    /// The column of cards an area can be dragged within: their frames are measured in it, and it takes the drop.
    func libraryAreaDrops(_ drag: AreaDrag) -> some View {
        coordinateSpace(.named(AreaDrag.space))
            .onDrop(of: [UTType.text], delegate: AreaDrop(drag: drag))
    }

    /// Move up, Move down and Reset order, in the area's menu and as VoiceOver's actions.
    private func libraryAreaMenu(_ area: LibraryArea, shown: [String], drag: AreaDrag) -> some View {
        let up = LibraryOrder.neighbor(shown, of: area.id, delta: -1) != nil
        let down = LibraryOrder.neighbor(shown, of: area.id, delta: 1) != nil
        return self
            .contextMenu {
                Button { drag.move(area.id, by: -1, shown: shown, title: area.title) } label: { Label("Move up", systemImage: "arrow.up") }
                    .disabled(!up)
                Button { drag.move(area.id, by: 1, shown: shown, title: area.title) } label: { Label("Move down", systemImage: "arrow.down") }
                    .disabled(!down)
                if !drag.isDefault {
                    Divider()
                    Button { drag.reset() } label: { Label("Reset order", systemImage: "arrow.counterclockwise") }
                }
            }
            .accessibilityAction(named: "Move up") { if up { drag.move(area.id, by: -1, shown: shown, title: area.title) } }
            .accessibilityAction(named: "Move down") { if down { drag.move(area.id, by: 1, shown: shown, title: area.title) } }
    }
}
