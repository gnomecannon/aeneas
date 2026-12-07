import Foundation
import CoreLocation
import EACore

/// One precise position for one capture (Places, Use Phone Location). It asks Core Location once with the best
/// accuracy, never tracks, never runs in the background, and gives up after 10 seconds. With Precise Location off for
/// Aeneas the system gives only an approximate area, which is said and saved as one (`approximate`). The position goes
/// to this device's own hub and nowhere else. The bill splitter's approximate one-shot is `ApproximateLocation`.
@MainActor
final class ExactLocation: NSObject, CLLocationManagerDelegate {
    static let shared = ExactLocation()

    /// What one ask gave.
    enum Outcome: Equatable {
        case found(CaptureLocation)
        /// Location is off for Aeneas (or Location Services for the whole device): the permission note says where.
        case refused
        /// Why there is no spot, as a sentence.
        case failed(String)
    }

    enum Why {
        static let restricted = "Location is restricted on this device."
        static let timedOut = "This device could not tell where it is in 10 seconds."
        static let unknown = "This device could not tell where it is right now."
        static let refused = "Aeneas is not allowed to use your location."
    }

    private let manager = CLLocationManager()
    private var asking: [CheckedContinuation<Void, Never>] = []
    private var locating: [CheckedContinuation<Result<CLLocation, Error>?, Never>] = []

    override private init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    private var status: CLAuthorizationStatus { manager.authorizationStatus }
    private var allowed: Bool {
        #if os(iOS)
        return status == .authorizedWhenInUse || status == .authorizedAlways
        #else
        return status == .authorized || status == .authorizedAlways
        #endif
    }

    /// Where the spot stands now. A switch turned on asks for permission first when it was never asked (when in use
    /// only), then for one position.
    func find() async -> Outcome {
        if status == .notDetermined {
            await withCheckedContinuation { c in
                asking.append(c)
                manager.requestWhenInUseAuthorization()
            }
        }
        if status == .restricted { return .failed(Why.restricted) }
        guard allowed else { return .refused }
        let approximate = manager.accuracyAuthorization == .reducedAccuracy
        let deadline = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Places.spotWait * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.finishLocating(nil)
        }
        defer { deadline.cancel() }
        let answer: Result<CLLocation, Error>? = await withCheckedContinuation { c in
            locating.append(c)
            // Once: the system stops by itself after one answer. Never startUpdatingLocation, which would track.
            manager.requestLocation()
        }
        switch answer {
        case nil:
            manager.stopUpdatingLocation()
            return .failed(Why.timedOut)
        case .failure(let error):
            if (error as? CLError)?.code == .denied { return .refused }
            return .failed(Why.unknown)
        case .success(let l):
            // A fix more than 100 km across is no spot, as on the web (CONTRACT.md, section 3, Places).
            guard l.horizontalAccuracy >= 0, l.horizontalAccuracy <= 100_000, CLLocationCoordinate2DIsValid(l.coordinate) else { return .failed(Why.unknown) }
            // An approximate area is kilometers across: its radius is said as an area, never as "within N m".
            let spot = CaptureLocation(lat: l.coordinate.latitude, lon: l.coordinate.longitude,
                                       accuracy_m: l.horizontalAccuracy, at: ISO.string(l.timestamp),
                                       approximate: approximate ? true : nil)
            return .found(Places.roundSpot(spot))
        }
    }

    private func finishLocating(_ answer: Result<CLLocation, Error>?) {
        let waiting = locating
        locating = []
        for c in waiting { c.resume(returning: answer) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            guard self.status != .notDetermined else { return }
            let waiting = self.asking
            self.asking = []
            for c in waiting { c.resume() }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        Task { @MainActor in self.finishLocating(.success(last)) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.finishLocating(.failure(error)) }
    }
}
