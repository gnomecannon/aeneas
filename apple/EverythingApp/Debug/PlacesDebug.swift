#if DEBUG
import Foundation
import EACore

/// `-EAPlacesSample YES`, Debug builds only: Places on, with two made-up places (Home, picked at home, and Gym) and a
/// capture made at the gym with its exact spot, to photograph Capture's Location, Settings, Places and a capture's Where in
/// sample mode, whose recording has no Places. Location shows Home (a choice kept a minute ago). With it:
///   -EAOpenItem 0f9e8d7c-6b5a-4321-8fed-00000000d003   that capture's page opens
///   -EASection settings -EASettingsPage places         Settings, Places opens
///   -EAPlacesExact YES                                 Capture opens with Location open, its switch on and a made-up spot found
@MainActor
enum PlacesDebug {
    static let homeId = "0f9e8d7c-6b5a-4321-8fed-00000000d001"
    static let gymId = "0f9e8d7c-6b5a-4321-8fed-00000000d002"
    static let captureId = "0f9e8d7c-6b5a-4321-8fed-00000000d003"

    static var on: Bool { UserDefaults.standard.bool(forKey: "EAPlacesSample") }
    static var exactOnOpen: Bool { UserDefaults.standard.bool(forKey: "EAPlacesExact") }
    /// The made-up spot `-EAPlacesExact` shows as found (near the made-up Gym), never asked of Core Location.
    static var spot: CaptureLocation { CaptureLocation(lat: 45.52318, lon: -122.67641, accuracy_m: 5, at: ISO.now()) }

    /// The module list with Places listed and on.
    static func withPlaces(_ list: [ModuleInfo]) -> [ModuleInfo] {
        var out = list.filter { $0.id != AppModule.places.rawValue }
        out.append(ModuleInfo(id: AppModule.places.rawValue, title: "Places", summary: "Say where you were when you capture.",
                              group: "On your devices", on: true, permissions: ["location"]))
        return out
    }

    static func seed(_ model: AppModel) async {
        let now = ISO.now()
        let made = ISO.string(Date().addingTimeInterval(-3 * 3600))
        let home = Entity(id: homeId, kind: .place, created_at: now, fields: ["name": "Home", "address": "12 Example St", "home": true])
        let gym = Entity(id: gymId, kind: .place, created_at: now, fields: ["name": "Gym", "lat": 45.5231, "lon": -122.6765])
        let capture = Entity(id: captureId, kind: .capture, created_at: made, fields: [
            "text": "Ask Jamie about the climbing wall hours", "source": "iphone", "processed": true, "suggested_kind": "task",
            "place_id": .string(gymId), "place": "Gym",
            "location": CaptureLocation(lat: 45.52318, lon: -122.67641, accuracy_m: 8, at: made).json,
        ])
        await model.engine.absorb([home, gym, capture])
        PlaceChoice.remember(homeId, at: Date().addingTimeInterval(-60))
        model.applyModules(model.modules)
    }
}
#endif
