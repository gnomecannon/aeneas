import SwiftUI
import MapKit
import EACore

/// Settings, Places (while the module is on): the places Capture's Location offers, each with its address and "Picked at
/// home" on the home one; Add, edit and Delete. Nothing is looked up: a place is what the owner typed, plus the spot of
/// a capture saved as a place. Deleting a place leaves past captures and diary lines as they were.
struct PlacesSettingsView: View {
    @EnvironmentObject var engine: SyncEngine
    /// Shown in a sheet from Capture's Edit places: a Done button closes it.
    var showsDone = false
    @Environment(\.dismiss) private var dismiss
    @State private var editing: PlaceEditing?
    @State private var deleting: Entity?

    static func summary(_ engine: SyncEngine) -> String { Places.summary(engine.list(.place, space: .personal)) }

    var body: some View {
        let places = Places.sorted(engine.list(.place, space: .personal))
        Form {
            SwiftUI.Section {
                Text(Places.Texts.intro).foregroundStyle(.secondary)
            }
            if places.isEmpty {
                SwiftUI.Section {
                    Text(Places.Texts.none)
                    Button(Places.Texts.addHome, systemImage: "house") { addHome() }
                    Button(Places.Texts.addPlace, systemImage: "plus") { editing = .new }
                }
            } else {
                SwiftUI.Section {
                    ForEach(places) { p in
                        Button { editing = .place(p.id) } label: { row(p) }
                            .buttonStyle(.plain)
                            .contextMenu {
                                Button("Edit", systemImage: "pencil") { editing = .place(p.id) }
                                Button("Delete", systemImage: "trash", role: .destructive) { deleting = p }
                            }
                            #if os(iOS)
                            .swipeActions {
                                Button("Delete", role: .destructive) { deleting = p }
                            }
                            #endif
                    }
                    Button(Places.Texts.addPlace, systemImage: "plus") { editing = .new }
                }
            }
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle("Places")
        .toolbar {
            if showsDone { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .sheet(item: $editing) { e in
            switch e {
            case .new: PlaceEditor(place: nil)
            case .place(let id): PlaceEditor(place: engine.get(id))
            }
        }
        .confirmationDialog("Delete \(StyleGuard.dashes(deleting?.placeName ?? "this place"))?",
                            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                if let p = deleting { Task { await engine.softDelete(p.id) } }
                deleting = nil
            }
        } message: {
            Text("Captures already made there keep saying where they were.")
        }
    }

    private func row(_ p: Entity) -> some View {
        HStack(spacing: 12) {
            Image(systemName: p.placeIsHome ? "house" : "mappin.and.ellipse").foregroundStyle(.tint).frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(StyleGuard.dashes(p.placeName))
                if let a = p.placeAddress { Text(StyleGuard.dashes(a)).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                if p.placeIsHome { Text(Places.Texts.pickedAtHome).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint("Edit it")
    }

    /// Home, picked while this device is on the home network.
    private func addHome() {
        Task { _ = await engine.create(kind: .place, space: .personal, fields: ["name": "Home", "home": true]) }
    }
}

/// Which place the editor sheet is for.
enum PlaceEditing: Identifiable, Hashable {
    case new
    case place(String)
    var id: String { if case .place(let id) = self { return id }; return "new" }
}

/// Add a place, or edit one: Name, Address (optional, as typed), the home toggle, and for a place with a spot of its
/// own, Forget the spot. Setting home on one place takes it off the others in the same change, as the hub does too.
struct PlaceEditor: View {
    @EnvironmentObject var engine: SyncEngine
    @Environment(\.dismiss) private var dismiss
    var place: Entity?
    /// The new or edited place's id, once saved (Capture's Location picks a place added from it).
    var onSaved: ((String) -> Void)? = nil
    @State private var name = ""
    @State private var address = ""
    @State private var home = false
    @State private var forgetSpot = false
    @State private var confirmDelete = false
    @State private var tried = false

    private var issue: String? { Places.placeIssue(name: name, address: address) }

    var body: some View {
        NavigationStack {
            Form {
                SwiftUI.Section {
                    TextField("Name", text: $name)
                    TextField("Address (optional)", text: $address, axis: .vertical).lineLimit(1...4)
                    Toggle(Places.Texts.homeToggle, isOn: $home)
                } footer: {
                    if tried, let issue { Text(issue).foregroundStyle(.dangerText) }
                    else { Text("The address is kept as you type it. Nothing looks it up.") }
                }
                if place?.placeSpot != nil {
                    SwiftUI.Section {
                        if forgetSpot {
                            Text("The spot is forgotten when you save.").foregroundStyle(.secondary)
                            Button("Keep the spot") { forgetSpot = false }
                        } else {
                            Text(Places.Texts.hasSpot).foregroundStyle(.secondary)
                            Button(Places.Texts.forgetSpot, role: .destructive) { forgetSpot = true }
                        }
                    } footer: {
                        Text("A capture with its exact spot near this one gets this place.")
                    }
                }
                if place != nil {
                    SwiftUI.Section {
                        Button("Delete", role: .destructive) { confirmDelete = true }
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle(place == nil ? Places.Texts.addPlace : "Edit place")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { save() } }
            }
            .confirmationDialog("Delete \(StyleGuard.dashes(place?.placeName ?? "this place"))?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    if let p = place { Task { await engine.softDelete(p.id) } }
                    dismiss()
                }
            } message: {
                Text("Captures already made there keep saying where they were.")
            }
            .onAppear {
                guard let p = place else { return }
                name = p.placeName
                address = p.str("address")
                home = p.placeIsHome
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 320)
        #endif
    }

    private func save() {
        tried = true
        guard issue == nil else { return }
        let cleanName = name.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
        let cleanAddress = address.trimmingCharacters(in: .whitespacesAndNewlines)
        var fields: [String: JSONValue] = ["name": .string(cleanName), "home": .bool(home)]
        if place == nil {
            if !cleanAddress.isEmpty { fields["address"] = .string(cleanAddress) }
        } else {
            fields["address"] = cleanAddress.isEmpty ? .null : .string(cleanAddress)
            if forgetSpot { fields["lat"] = .null; fields["lon"] = .null }
        }
        let id = place?.id ?? UUID().uuidString.lowercased()
        let others = home ? Places.live(engine.list(.place, space: .personal)).filter { $0.id != id && $0.placeIsHome } : []
        Task {
            if place == nil { _ = await engine.create(kind: .place, space: .personal, fields: fields, id: id) }
            else { _ = await engine.update(id, fields: fields) }
            // At most one place is the home one.
            for o in others { _ = await engine.update(o.id, fields: ["home": false]) }
        }
        onSaved?(id)
        dismiss()
    }
}

/// A capture's Where: the place, the spot with how close it is, Open in Maps and, for an exact spot, Save as a place.
/// Shown only when the capture has a place or a spot.
struct CaptureWhereSection: View {
    @EnvironmentObject var engine: SyncEngine
    @EnvironmentObject var model: AppModel
    var capture: Entity
    @State private var naming = false
    @State private var newName = ""
    @State private var note: String?
    @State private var noteIsProblem = false

    /// The name the hub wrote when it sorted the capture, else (sorted later, or saved away from the hub) the picked
    /// place's own name.
    private var placeName: String? {
        if let p = capture.capturePlace { return p }
        guard let id = capture.capturePlaceId, let p = engine.get(id), !p.isDeleted else { return nil }
        let n = p.placeName
        return n.isEmpty ? nil : n
    }

    var body: some View {
        let place = placeName
        let spot = capture.captureLocation
        if place != nil || spot != nil {
            SwiftUI.Section("Where") {
                if let place {
                    LabeledContent("Place") { Text(StyleGuard.dashes(place)).textSelection(.enabled) }
                }
                if let spot {
                    LabeledContent("Spot") {
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(Places.spotWords(spot)).textSelection(.enabled)
                            let how = Places.spotAccuracy(spot)
                            if !how.isEmpty { Text(how).font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                    Button(Places.Texts.openInMaps, systemImage: "map") { MapsLink.open(spot, name: place) }
                        .accessibilityHint("Opens Apple Maps at this spot. The position goes to Apple only now.")
                    // An approximate area is kilometers across: a place there would catch captures that were not made
                    // at it.
                    if !spot.isApproximate, model.isOn(.places) {
                        Button(Places.Texts.saveAsPlace, systemImage: "mappin.and.ellipse") { newName = ""; naming = true }
                    }
                }
                if let note {
                    Text(note).font(.footnote).foregroundStyle(noteIsProblem ? AnyShapeStyle(.dangerText) : AnyShapeStyle(.secondary))
                }
            }
            .alert(Places.Texts.saveAsPlace, isPresented: $naming) {
                TextField("Name", text: $newName)
                Button("Save") { if let spot { saveAsPlace(spot) } }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("A place at this capture's spot. A later capture made near it gets it too.")
            }
        }
    }

    private func saveAsPlace(_ spot: CaptureLocation) {
        if let issue = Places.placeIssue(name: newName) {
            note = issue
            noteIsProblem = true
            return
        }
        let clean = newName.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
        Task { _ = await engine.create(kind: .place, space: .personal, fields: ["name": .string(clean), "lat": .number(spot.lat), "lon": .number(spot.lon)]) }
        note = "Saved as a place: \(clean)"
        noteIsProblem = false
    }
}

/// Apple Maps at a capture's spot, through MapKit. The position goes to Apple only on this tap.
enum MapsLink {
    @MainActor static func open(_ spot: CaptureLocation, name: String?) {
        let location = CLLocation(latitude: spot.lat, longitude: spot.lon)
        let item: MKMapItem
        if #available(iOS 26, macOS 26, *) {
            item = MKMapItem(location: location, address: nil)
        } else {
            item = MKMapItem(placemark: MKPlacemark(coordinate: location.coordinate))
        }
        item.name = name ?? "Capture"
        item.openInMaps(launchOptions: nil)
    }
}
