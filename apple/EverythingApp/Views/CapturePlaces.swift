import SwiftUI
import EACore

/// Capture's Location line, its places and the Use Phone Location switch (Places, while the module is on): what the
/// next save goes with, on Capture, the Mac's quick capture panel and the menu bar's capture field. The line shows the
/// guess (`placeGuess`) until a place is picked; the switch is off when Capture opens and after every save, so it is
/// never left on.
@MainActor
final class CapturePlaceState: ObservableObject {
    /// A place picked by hand on this Capture. Nil until one is picked: the Location line shows the guess till then.
    enum Pick: Equatable {
        case place(String)
        case noPlace
    }

    /// Where the spot for this one capture stands.
    enum Spot: Equatable {
        case idle
        case finding
        case found(CaptureLocation)
        case refused
        case failed(String)
    }

    @Published private(set) var picked: Pick?
    /// Capture's Location line is open (the places and the switch showing).
    @Published private(set) var expanded = false
    @Published private(set) var exactOn = false
    @Published private(set) var spot: Spot = .idle
    /// What the last save said about a spot it went without ("Saved without the exact spot: ..."), until the switch is
    /// turned on again or the next save.
    @Published private(set) var savedWithout: String?
    /// Each turn of the switch: an answer for an earlier one is dropped.
    private var turn = 0

    /// The device reaches the hub by its home route (Apple `route.kind == .home`) right now.
    static func onHome(_ engine: SyncEngine) -> Bool { engine.status == .online && engine.route?.kind == .home }

    /// The guess with nothing picked: the choice saved on this device in the last hour, else the home place on
    /// the home network, else none. The Watch's captures get it too (never a spot).
    static func guess(_ engine: SyncEngine, now: Date = Date()) -> String? {
        Places.placeGuess(places: engine.list(.place, space: .personal), last: PlaceChoice.load(), onHome: onHome(engine), now: now)
    }

    /// The place the Location line shows, which is the one the save goes with. A picked place deleted since is no place.
    func shownPlace(_ engine: SyncEngine) -> String? {
        switch picked {
        case .place(let id)?: return Places.live(engine.list(.place, space: .personal)).contains { $0.id == id } ? id : nil
        case .noPlace?: return nil
        case nil: return Self.guess(engine)
        }
    }

    func pick(_ id: String?) { picked = id.map(Pick.place) ?? .noPlace }

    func setExpanded(_ open: Bool) { expanded = open }

    /// The switch. On: one ask for the position (permission first when never asked). Off: whatever was found is dropped.
    func setExact(_ on: Bool) {
        turn += 1
        exactOn = on
        savedWithout = nil
        guard on else { spot = .idle; return }
        spot = .finding
        let mine = turn
        Task {
            let outcome = await ExactLocation.shared.find()
            guard mine == turn else { return }
            switch outcome {
            case .found(let loc): spot = .found(loc)
            case .refused: spot = .refused
            case .failed(let why): spot = .failed(why)
            }
        }
    }

    /// For Save: the spot when the switch is on, waiting up to 10 seconds for one still being found; else why there is
    /// none (nil when the switch is off).
    func spotForSave() async -> (spot: CaptureLocation?, missing: String?) {
        guard exactOn else { return (nil, nil) }
        let mine = turn
        let until = Date().addingTimeInterval(Places.spotWait)
        while spot == .finding, mine == turn, Date() < until {
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        switch spot {
        case .found(let loc): return (loc, nil)
        case .refused: return (nil, ExactLocation.Why.refused)
        case .failed(let why): return (nil, why)
        case .finding: return (nil, ExactLocation.Why.timedOut)
        case .idle: return (nil, nil)
        }
    }

    /// After each save: the place is kept on this device for the next Capture within the hour, the switch goes
    /// off and the spot is dropped.
    func didSave(placeId: String?, missing: String?) {
        PlaceChoice.remember(placeId)
        picked = nil
        expanded = false
        turn += 1
        exactOn = false
        spot = .idle
        savedWithout = missing.map(Places.savedWithoutLine)
    }

    #if DEBUG
    /// `-EAPlacesExact YES` (PlacesDebug): the switch on with a made-up spot already found, without asking Core Location,
    /// whose permission prompt a simulator cannot answer without a tap.
    func debugFound(_ loc: CaptureLocation) {
        turn += 1
        expanded = true
        exactOn = true
        savedWithout = nil
        spot = .found(loc)
    }
    #endif

    /// Capture opened again (or the panel shown): the switch is off and no spot is kept.
    func reset() {
        expanded = false
        turn += 1
        exactOn = false
        spot = .idle
        savedWithout = nil
    }
}

/// This device in the switch's name: "Use Phone Location" on an iPhone, "Use iPad Location", "Use Mac Location".
enum LocationDevice {
    static var name: String {
        #if os(macOS)
        return "Mac"
        #else
        return UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "Phone"
        #endif
    }
    static var switchLabel: String { Places.Texts.useLocation(name) }
}

/// Capture's Location (Places, while the module is on), one line that says what the capture goes with ("Location
/// Home", with a filled arrow while the device's position is on) and opens, in place, to the saved places, None, Add a
/// place and Edit places, and the Use Phone Location switch. Closed when Capture opens and after every save.
/// `onAdd` nil leaves Add a place out (the Mac's small capture windows, where Edit places has Add).
struct CaptureLocationSection: View {
    @EnvironmentObject var engine: SyncEngine
    /// The theme's accent: on the Mac the system's tint is not the theme's.
    @Environment(\.eaTheme) private var theme
    @ObservedObject var state: CapturePlaceState
    var onAdd: (() -> Void)?
    var onEdit: () -> Void

    private var accent: Color { theme?.accent ?? Color.accentColor }

    var body: some View {
        let places = Places.sorted(engine.list(.place, space: .personal))
        let shown = state.shownPlace(engine)
        let name = shown.flatMap { id in places.first { $0.id == id }?.placeName }.map(StyleGuard.dashes) ?? Places.Texts.noLocation
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.snappy(duration: 0.2)) { state.setExpanded(!state.expanded) } } label: {
                HStack(spacing: 6) {
                    Image(systemName: "mappin.and.ellipse").foregroundStyle(accent)
                    Text(Places.Texts.location)
                    Text(name).foregroundStyle(.secondary).lineLimit(1)
                    if state.exactOn { Image(systemName: "location.fill").font(.footnote).foregroundStyle(accent) }
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(state.expanded ? 180 : 0))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(Places.Texts.location): \(name)\(state.exactOn ? ", \(LocationDevice.switchLabel) on" : "")")
            .accessibilityHint(state.expanded ? "Hides the places" : "Shows the saved places and \(LocationDevice.switchLabel)")
            if state.expanded {
                VStack(alignment: .leading, spacing: 0) {
                    if places.count > 6 {
                        ScrollView { choices(places, shown: shown) }.frame(maxHeight: 240)
                    } else {
                        choices(places, shown: shown)
                    }
                    HStack(spacing: 18) {
                        if let onAdd { Button(Places.Texts.addPlace, systemImage: "plus") { onAdd() } }
                        Button(Places.Texts.editPlaces, systemImage: "list.bullet") { onEdit() }
                    }
                    .buttonStyle(.borderless)
                    // In the theme's color, so they read as actions and not as places to pick.
                    .foregroundStyle(accent)
                    .font(.subheadline)
                    .padding(.vertical, 10)
                    Divider()
                    Toggle(isOn: Binding(get: { state.exactOn }, set: { state.setExact($0) })) {
                        Text(LocationDevice.switchLabel)
                    }
                    .toggleStyle(.switch)
                    .tint(theme?.accent)
                    .padding(.top, 10)
                    .accessibilityHint("Adds where you are to this one capture")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
    }

    /// The saved places and None, each a row with a check on the one the capture goes with.
    private func choices(_ places: [Entity], shown: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(places) { p in choice(StyleGuard.dashes(p.placeName), id: p.id, shown: shown) }
            choice(Places.Texts.noLocation, id: nil, shown: shown)
        }
    }

    private func choice(_ title: String, id: String?, shown: String?) -> some View {
        let on = shown == id
        return Button { state.pick(id) } label: {
            HStack {
                Text(title).lineLimit(1)
                Spacer(minLength: 8)
                if on { Image(systemName: "checkmark").font(.subheadline.weight(.semibold)).foregroundStyle(accent) }
            }
            .padding(.vertical, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// What the switch found, under the box: "Finding where you are", "Exact spot, within 8 m", the approximate area's
/// line, the way to Settings when location is off for Aeneas, why there is none, or what the last save went without.
struct ExactLocationStatus: View {
    @ObservedObject var state: CapturePlaceState

    var body: some View {
        switch state.spot {
        case .idle:
            if let note = state.savedWithout { Text(note).font(.footnote).foregroundStyle(.warnText) }
        case .finding:
            HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text(Places.Texts.finding).font(.footnote).foregroundStyle(.secondary)
            }
        case .found(let loc):
            Label(Places.foundLine(loc), systemImage: loc.isApproximate ? "location.slash" : "location.fill")
                .font(.footnote)
                .foregroundStyle(loc.isApproximate ? AnyShapeStyle(.warnText) : AnyShapeStyle(.secondary))
        case .refused:
            PermissionOffNote(permission: .location)
        case .failed(let why):
            Text("No exact spot: \(why)").font(.footnote).foregroundStyle(.warnText)
        }
    }
}
