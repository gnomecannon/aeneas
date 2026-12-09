#if os(iOS)
import CoreLocation
import Foundation
import UIKit
import WeatherKit
import EACore

/// The Today widgets' weather (CONTRACT.md, Home and Lock Screen widgets): Apple Weather, the source the phone's own
/// Weather app uses. The widget finds an approximate spot (the reduced accuracy any app can be limited to), rounds it to
/// about a kilometer, and asks Apple Weather for the sky now, today's high and low, and the next hours. One reading
/// every half hour at most, kept in the app group for every Today widget; nothing goes to the hub.
enum WidgetWeatherReader {
    /// The weather to show and, when there is none, why.
    static func current(now: Date = Date()) async -> (weather: WidgetWeather?, note: WidgetWeatherNote?) {
        let c = SharedConfig.shared
        let kept = c.widgetWeather
        let shown = kept?.isShown(now: now) == true ? kept : nil
        if let kept, kept.isFresh(now: now) { return (kept, nil) }

        let manager = CLLocationManager()
        switch manager.authorizationStatus {
        case .notDetermined: return (shown, shown == nil ? .needsLocation : nil)
        case .denied, .restricted: return (nil, .locationOff)
        default: break
        }
        guard manager.isAuthorizedForWidgetUpdates else { return (nil, .locationOff) }
        guard let spot = await OneShotLocation.find() else {
            c.widgetWeatherTrouble = "location: no spot came within a few seconds"
            return (shown, shown == nil ? .unavailable : nil)
        }

        let r = WidgetWeather.rounded(lat: spot.coordinate.latitude, lon: spot.coordinate.longitude)
        do {
            let (sky, days, hours) = try await WeatherService.shared.weather(for: CLLocation(latitude: r.lat, longitude: r.lon),
                                                                             including: .current, .daily, .hourly)
            let today = days.first { Calendar.current.isDate($0.date, inSameDayAs: now) } ?? days.first
            let next = hours.filter { $0.date > now.addingTimeInterval(-3600) }.prefix(8).map {
                WidgetWeather.Hour(at: $0.date, celsius: $0.temperature.converted(to: .celsius).value, symbol: filled($0.symbolName))
            }
            let legal = try? await WeatherService.shared.attribution.legalPageURL.absoluteString
            let w = WidgetWeather(at: now, symbol: filled(sky.symbolName), condition: sky.condition.description,
                                  celsius: sky.temperature.converted(to: .celsius).value,
                                  highCelsius: today?.highTemperature.converted(to: .celsius).value,
                                  lowCelsius: today?.lowTemperature.converted(to: .celsius).value,
                                  precipitationChance: today?.precipitationChance, hours: Array(next),
                                  legalURL: legal ?? kept?.legalURL)
            c.widgetWeather = w
            c.widgetWeatherTrouble = nil
            return (w, nil)
        } catch {
            c.widgetWeatherTrouble = "weather: \(String(describing: error).prefix(300))"
            return (shown, shown == nil ? .unavailable : nil)
        }
    }

    /// The filled symbol where there is one: it is the one with colors (a yellow sun, a blue drop).
    private static func filled(_ name: String) -> String {
        name.hasSuffix(".fill") || UIImage(systemName: name + ".fill") == nil ? name : name + ".fill"
    }
}

/// One approximate spot: the last one the system has from the past half hour, else one asked for, waiting at most a
/// few seconds.
@MainActor
private final class OneShotLocation: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var waiting: CheckedContinuation<CLLocation?, Never>?

    static func find(timeout: Duration = .seconds(6)) async -> CLLocation? {
        let one = OneShotLocation()
        return await one.run(timeout)
    }

    private func run(_ timeout: Duration) async -> CLLocation? {
        if let last = manager.location, Date().timeIntervalSince(last.timestamp) < 30 * 60 { return last }
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyReduced
        return await withCheckedContinuation { c in
            waiting = c
            manager.requestLocation()
            Task { @MainActor in
                try? await Task.sleep(for: timeout)
                self.finish(self.manager.location)
            }
        }
    }

    private func finish(_ spot: CLLocation?) {
        waiting?.resume(returning: spot)
        waiting = nil
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let spot = locations.last
        Task { @MainActor in self.finish(spot) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.finish(self.manager.location) }
    }
}
#endif
