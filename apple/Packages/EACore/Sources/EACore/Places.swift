import Foundation

// Places (since 2026-12-07, CONTRACT.md section 2 `place` and the capture's `place_id`, `place`, `location`; section 3,
// Places; module `places`): where a capture was made, as a saved place the owner picked, the exact spot of one capture
// they turned Include exact location on for, or both. Nothing here looks anything up: no address becomes a position and
// no position an address. What the apps need of packages/shared `places.ts` is ported here word for word, and both sides
// read packages/shared/test/place-cases.json, so every device guesses and words a place the same.

/// The spot a device found for one capture, taken only while Include exact location was on. `approximate` is true when
/// the device gave only an approximate area (Precise Location is off for the app).
public struct CaptureLocation: Codable, Equatable, Hashable, Sendable {
    public var lat: Double
    public var lon: Double
    /// The device's own radius in meters.
    public var accuracy_m: Double?
    /// When the device found it.
    public var at: String?
    public var approximate: Bool?

    public init(lat: Double, lon: Double, accuracy_m: Double? = nil, at: String? = nil, approximate: Bool? = nil) {
        self.lat = lat; self.lon = lon; self.accuracy_m = accuracy_m; self.at = at; self.approximate = approximate
    }

    /// Only an approximate area, kilometers across.
    public var isApproximate: Bool { approximate == true }

    /// Within the ranges the contract allows (a spot outside them is refused by the hub with 422).
    public var isValid: Bool {
        guard lat.isFinite, lon.isFinite, (-90...90).contains(lat), (-180...180).contains(lon) else { return false }
        if let a = accuracy_m, !(a.isFinite && (0...100_000).contains(a)) { return false }
        if let t = at, !(10...40).contains(t.count) { return false }
        return true
    }

    /// As a capture's `location` field: only the keys that are set, as the hub writes it.
    public var json: JSONValue {
        var o: [String: JSONValue] = ["lat": .number(lat), "lon": .number(lon)]
        if let a = accuracy_m { o["accuracy_m"] = .number(a) }
        if let t = at { o["at"] = .string(t) }
        if approximate == true { o["approximate"] = true }
        return .object(o)
    }

    /// A capture's `location` field, or nil for none or one that is not a position.
    public init?(_ value: JSONValue?) {
        guard let o = value?.objectValue, case .number(let lat)? = o["lat"], case .number(let lon)? = o["lon"] else { return nil }
        self.init(lat: lat, lon: lon, accuracy_m: o["accuracy_m"]?.doubleValue, at: o["at"]?.stringValue,
                  approximate: o["approximate"]?.boolValue == true ? true : nil)
    }
}

/// What Capture's chip remembers on a device: the last choice saved (`id` nil for No place) and when.
public struct PlaceChoice: Codable, Equatable, Sendable {
    public var id: String?
    public var at: String

    public init(id: String?, at: String) { self.id = id; self.at = at }

    // `id` is written even when it is nil, so No place reads back as a choice and not as a missing key.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(at, forKey: .at)
    }

    /// Where this device keeps it (`UserDefaults`), so the next Capture within the hour shows it again.
    public static let defaultsKey = "places.lastChoice"

    public static func load(from defaults: UserDefaults = .standard) -> PlaceChoice? {
        guard let d = defaults.data(forKey: defaultsKey) else { return nil }
        return try? JSONDecoder().decode(PlaceChoice.self, from: d)
    }

    /// Kept after each save: what the chip showed, and when.
    public static func remember(_ id: String?, at date: Date = Date(), in defaults: UserDefaults = .standard) {
        guard let d = try? JSONEncoder().encode(PlaceChoice(id: id, at: ISO.string(date))) else { return }
        defaults.set(d, forKey: defaultsKey)
    }
}

public enum Places {
    public static let nameMax = 60
    public static let addressMax = 300
    /// How long a choice made on Capture is shown again on the next one.
    public static let guessWindow: TimeInterval = 60 * 60
    /// How long Save waits for the spot before saving without it.
    public static let spotWait: TimeInterval = 10

    /// The words every Apple screen uses for Places, kept here so a test can check them for dashes.
    public enum Texts {
        /// Capture's Location line: "Location", then the place the capture goes with, or None.
        public static let location = "Location"
        public static let noLocation = "None"
        public static let addPlace = "Add a place"
        public static let editPlaces = "Edit places"
        /// The switch that takes this device's precise position for one capture: "Use Phone Location" on an iPhone,
        /// "Use iPad Location", "Use Mac Location".
        public static func useLocation(_ device: String) -> String { "Use \(device) Location" }
        public static let homeToggle = "Picked when this device is on your home network"
        public static let pickedAtHome = "Picked at home"
        public static let finding = "Finding where you are"
        public static let approximate = "Only an approximate area: Precise Location is off for Aeneas in Settings."
        public static let intro = "Places you pick on Capture. Nothing is looked up: a place is the name and address you type."
        public static let none = "No places yet."
        public static let addHome = "Add Home"
        public static let hasSpot = "Has its own spot, from a capture"
        public static let forgetSpot = "Forget the spot"
        public static let saveAsPlace = "Save as a place"
        public static let openInMaps = "Open in Maps"
        public static let savedWithout = "Saved without the exact spot"
        public static let noneYet = "None yet"
    }

    // MARK: places

    /// A place's name as it is shown and written into the diary: one line, trimmed, inner spaces made one.
    public static func name(_ p: Entity) -> String { oneLine(p.str("name")) }

    /// Text as one line: runs of spaces and line breaks become one space, and the ends are trimmed.
    static func oneLine(_ s: String) -> String {
        s.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    }

    /// The places that can be picked: places not deleted, with a name.
    public static func live(_ places: [Entity]) -> [Entity] {
        places.filter { $0.kind == .place && !$0.isDeleted && !name($0).isEmpty }
    }

    /// In the order the chip and Settings list them: the home place first, then by name.
    public static func sorted(_ places: [Entity]) -> [Entity] {
        live(places).sorted { a, b in
            let ha = a.placeIsHome, hb = b.placeIsHome
            if ha != hb { return ha }
            let c = name(a).localizedCaseInsensitiveCompare(name(b))
            return c == .orderedSame ? a.id < b.id : c == .orderedAscending
        }
    }

    /// Settings' summary line: "Home, Gym and 2 more", "Home and Gym", or "None yet".
    public static func summary(_ places: [Entity]) -> String {
        let names = sorted(places).map(name)
        switch names.count {
        case 0: return Texts.noneYet
        case 1: return names[0]
        case 2: return "\(names[0]) and \(names[1])"
        case 3: return "\(names[0]), \(names[1]) and \(names[2])"
        default: return "\(names[0]), \(names[1]) and \(names.count - 2) more"
        }
    }

    /// What a place's name and address may be (the editor checks before it saves, as the hub does).
    public static func placeIssue(name: String, address: String = "") -> String? {
        // JavaScript's trim and length, as packages/shared counts them.
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if n.isEmpty { return "Give the place a name." }
        if n.utf16.count > nameMax { return "Keep the name to \(nameMax) characters." }
        if n.unicodeScalars.contains(where: { $0 == "\n" || $0 == "\r" }) { return "Keep the name on one line." }
        if address.utf16.count > addressMax { return "Keep the address to \(addressMax) characters." }
        return nil
    }

    // MARK: the chip

    /// The place Capture's chip shows when it opens: the choice saved on this device in the last hour (No place
    /// included), else the home place while the device reaches the hub on the home network, else none. A chosen place
    /// deleted since counts as no choice.
    public static func placeGuess(places: [Entity], last: PlaceChoice?, onHome: Bool, now: Date = Date()) -> String? {
        let alive = live(places)
        if let last, let at = ISO.date(last.at) {
            let age = now.timeIntervalSince(at)
            // A choice from the future (a clock moved back) is not trusted past a few minutes.
            if age < guessWindow, age > -5 * 60 {
                guard let id = last.id else { return nil }
                if alive.contains(where: { $0.id == id }) { return id }
            }
        }
        guard onHome else { return nil }
        return alive.filter(\.placeIsHome).sorted { $0.updated_at > $1.updated_at }.first?.id
    }

    /// A capture that goes to the work space keeps no place and no spot.
    public static func isWorkCapture(_ text: String) -> Bool {
        text.range(of: #"^\s*work:"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    // MARK: the spot

    /// JavaScript's Math.round: halves go up, toward positive infinity.
    private static func jsRound(_ n: Double) -> Double { (n + 0.5).rounded(.down) }

    /// The spot as stored: about a meter (5 decimals), the radius a whole meter.
    public static func roundSpot(_ loc: CaptureLocation) -> CaptureLocation {
        func r(_ n: Double, _ d: Double) -> Double { jsRound(n * pow(10, d)) / pow(10, d) }
        return CaptureLocation(lat: r(loc.lat, 5), lon: r(loc.lon, 5), accuracy_m: loc.accuracy_m.map(jsRound),
                               at: (loc.at?.isEmpty ?? true) ? nil : loc.at, approximate: loc.approximate == true ? true : nil)
    }

    /// A number with `d` decimals, as toFixed writes it, without a minus on a zero ("-0.00000" is "0.00000").
    static func fixed(_ n: Double, _ d: Int) -> String {
        let s = String(format: "%.\(d)f", n)
        if s.hasPrefix("-"), s.dropFirst().allSatisfy({ $0 == "0" || $0 == "." }) { return String(s.dropFirst()) }
        return s
    }

    /// The spot in words: "45.52310, -122.67650", or for an approximate area "near 45.52, -122.68".
    public static func spotWords(_ loc: CaptureLocation) -> String {
        loc.isApproximate ? "near \(fixed(loc.lat, 2)), \(fixed(loc.lon, 2))" : "\(fixed(loc.lat, 5)), \(fixed(loc.lon, 5))"
    }

    /// How close the spot is: "within 8 m", "within 1.2 km", "an approximate area", or nothing when the device did not say.
    public static func spotAccuracy(_ loc: CaptureLocation) -> String {
        if loc.isApproximate { return "an approximate area" }
        guard let a = loc.accuracy_m else { return "" }
        return a < 1000 ? "within \(Int(max(1, jsRound(a)))) m" : "within \(fixed(a / 1000, 1)) km"
    }

    /// What a diary line ends with: " (at Gym)", " (at 45.52310, -122.67650)", " (at Gym, 45.52310, -122.67650)",
    /// " (near 45.52, -122.68)", " (at Gym, near 45.52, -122.68)"; nothing with neither.
    public static func whereSuffix(place: String?, location: CaptureLocation?) -> String {
        let p = oneLine(place ?? "")
        guard let loc = location else { return p.isEmpty ? "" : " (at \(p))" }
        if loc.isApproximate { return p.isEmpty ? " (\(spotWords(loc)))" : " (at \(p), \(spotWords(loc)))" }
        return " (at \(p.isEmpty ? "" : "\(p), ")\(spotWords(loc)))"
    }

    /// What Capture says under the box once the device answered: "Exact spot, within 8 m", or the approximate area's line.
    public static func foundLine(_ loc: CaptureLocation) -> String {
        if loc.isApproximate { return Texts.approximate }
        let how = spotAccuracy(loc)
        return how.isEmpty ? "Exact spot" : "Exact spot, \(how)"
    }

    /// What Capture says after a save the spot did not make it into: "Saved without the exact spot: <why>".
    public static func savedWithoutLine(_ why: String) -> String {
        let w = why.trimmingCharacters(in: .whitespacesAndNewlines)
        return w.isEmpty ? "\(Texts.savedWithout)." : "\(Texts.savedWithout): \(w)"
    }
}

// MARK: typed accessors

extension Entity {
    /// A place's name, one line and trimmed.
    public var placeName: String { Places.name(self) }
    /// A place's address as typed, or nil.
    public var placeAddress: String? {
        let a = str("address").trimmingCharacters(in: .whitespacesAndNewlines)
        return a.isEmpty ? nil : a
    }
    public var placeLat: Double? { if case .number(let n)? = fields["lat"] { return n }; return nil }
    public var placeLon: Double? { if case .number(let n)? = fields["lon"] { return n }; return nil }
    /// A place's own spot (both or neither), set only by Save as a place from a capture's exact spot.
    public var placeSpot: (lat: Double, lon: Double)? {
        guard let lat = placeLat, let lon = placeLon else { return nil }
        return (lat, lon)
    }
    /// The place picked while the device reaches the hub on the home network.
    public var placeIsHome: Bool { bool("home") == true }

    /// A capture's saved place, by id.
    public var capturePlaceId: String? {
        guard let s = string("place_id"), !s.isEmpty else { return nil }
        return s
    }
    /// The place's name as the hub wrote it when it sorted the capture.
    public var capturePlace: String? {
        let p = Places.oneLine(str("place"))
        return p.isEmpty ? nil : p
    }
    /// The spot the device found for this one capture.
    public var captureLocation: CaptureLocation? { CaptureLocation(fields["location"]) }
}
