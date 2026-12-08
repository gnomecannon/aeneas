import SwiftUI
import EACore
#if canImport(WidgetKit)
import WidgetKit
#endif
#if os(iOS)
import CoreLocation
import UIKit
#endif

/// Settings, Theme, Widgets (CONTRACT.md, Home and Lock Screen widgets): how each Today widget's parts are chosen,
/// location for its weather, and Apple Weather's mark and sources. The widget's own Edit Widget holds the choices.
struct WidgetSettingsView: View {
    #if os(iOS)
    @State private var status = CLLocationManager().authorizationStatus
    @State private var asking = false
    #endif
    @Environment(\.openURL) private var openURL

    static let editHint = "Hold a Today widget and choose Edit Widget to pick its parts. Each widget keeps its own, so a large one and a medium one under it can split them."
    static let lockHint = "Only when unlocked shows a count instead of names while the device is locked."

    /// What Theme's Widgets row says.
    static var summary: String {
        #if os(iOS)
        let m = CLLocationManager()
        switch m.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways: return m.isAuthorizedForWidgetUpdates ? "Weather on" : "Weather needs location for widgets"
        case .denied, .restricted: return "Weather needs location"
        default: return "Weather not set up"
        }
        #else
        return "Edit Widget picks each part"
        #endif
    }

    var body: some View {
        Form {
            SwiftUI.Section {
                Text(Self.editHint)
                Text(Self.lockHint).foregroundStyle(.secondary)
            } header: {
                Text("Choosing the parts")
            }
            .themedRow()
            #if os(iOS)
            weather
            #endif
        }
        .formStyle(.grouped)
        .themedScreen()
        .navigationTitle("Widgets")
        #if os(iOS)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            let m = CLLocationManager()
            status = m.authorizationStatus
            widgetsToo = m.isAuthorizedForWidgetUpdates
            WidgetCenter.shared.reloadAllTimelines()
        }
        #endif
    }

    #if os(iOS)
    /// Allowed for the widgets too: location allowed only While Using the App (Places asked before the widgets
    /// wanted it) does not reach them.
    private var allowed: Bool { (status == .authorizedWhenInUse || status == .authorizedAlways) && widgetsToo }
    @State private var widgetsToo = CLLocationManager().isAuthorizedForWidgetUpdates

    private var statusWords: String {
        switch status {
        case .authorizedWhenInUse, .authorizedAlways: return widgetsToo ? "Allowed" : "Not for widgets"
        case .denied, .restricted: return "Off"
        default: return "Not asked yet"
        }
    }

    @ViewBuilder private var weather: some View {
        SwiftUI.Section {
            LabeledContent("Location for weather", value: statusWords)
            if status == .notDetermined {
                Button("Allow location for weather") { allow() }.disabled(asking)
            } else if !allowed {
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
                Text("In Location, choose While Using the App or Widgets.").font(.footnote).foregroundStyle(.secondary)
            }
            Link(destination: URL(string: SharedConfig.shared.widgetWeather?.legalURL ?? WidgetWeather.legalFallback)!) {
                HStack {
                    Text("\u{F8FF} Weather").foregroundStyle(Color.primary)
                    Spacer()
                    Text("Data sources").font(.subheadline)
                }
            }
        } header: {
            Text("Weather")
        } footer: {
            Text("From Apple Weather, as in the Weather app. The widget sends Apple an approximate spot, rounded to about a kilometer, at most every half hour. Nothing goes to your hub.")
        }
        .themedRow()
    }

    private func allow() {
        asking = true
        Task {
            _ = await ApproximateLocation.shared.requestPermission()
            status = CLLocationManager().authorizationStatus
            widgetsToo = CLLocationManager().isAuthorizedForWidgetUpdates
            asking = false
            WidgetCenter.shared.reloadAllTimelines()
        }
    }
    #endif
}
