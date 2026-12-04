import Foundation

/// `GET /api/senders` : un expediteur, ses trois tarifs et le prix du kilo.
public struct Sender: Codable, Sendable, Equatable, Identifiable, Hashable {
    public var id: Int
    public var name: String
    public var price: Double
    public var litPrice: Double
    public var bjPrice: Double
    /// le kilo paye en plus (absent d'un serveur plus ancien : 1 €)
    public var kgPrice: Double?
    public var createdAt: String?
    /// son espace prive (absent d'un serveur plus ancien)
    public var portail: PortailExpediteur?
}

/// L'espace prive d'un expediteur : `lien` s'il en a un actif (sur le
/// domaine du portail ; un simple chemin sur un serveur local). "Autre"
/// (plusieurs expediteurs) n'en a jamais.
public struct PortailExpediteur: Codable, Sendable, Equatable, Hashable {
    public var possible: Bool
    public var lien: String?
    public var creeLe: String?

    public func url(sur serveur: URL) -> URL? {
        guard let lien else { return nil }
        return URL(string: lien, relativeTo: serveur)?.absoluteURL
    }
}

/// Les tarifs, tels que `PUT /api/senders/:id` les attend.
public enum PriceField: String, Sendable, CaseIterable, Identifiable {
    case price, litPrice, bjPrice, kgPrice
    public var id: String { rawValue }
    public var label: String {
        switch self {
        case .price: "Normal"
        case .litPrice: "LIT"
        case .bjPrice: "BJ"
        case .kgPrice: "Le kilo"
        }
    }

    /// l'unite affichee apres le montant
    public var unite: String { self == .kgPrice ? "€/kg" : "€" }

    public func value(in sender: Sender) -> Double {
        switch self {
        case .price: sender.price
        case .litPrice: sender.litPrice
        case .bjPrice: sender.bjPrice
        case .kgPrice: sender.kgPrice ?? 1
        }
    }
}

/// `GET /api/debts` : ce qu'un expediteur nous doit.
public struct Debt: Codable, Sendable, Equatable, Identifiable {
    public var senderName: String
    public var owed: Double
    public var count: Int
    public var id: String { senderName }
}

/// `GET /api/senders/merge-candidates` : qui peut etre regroupe en "Autre".
public struct MergeCandidate: Codable, Sendable, Equatable, Identifiable {
    public var id: Int
    public var name: String
    public var ca: Double
    public var colisCount: Int
    public var pct: Double
    /// un expediteur au-dessus de 25 % du CA est protege
    public var mergeable: Bool
}

public struct MergeResult: Codable, Sendable, Equatable {
    public var moved: Int
    public var target: String
}

public struct PayResult: Codable, Sendable, Equatable {
    public var count: Int
}

/// `GET /api/acces-bot` : les personnes ajoutees au bot depuis l'app, et
/// celles qui lui ont ecrit sans acces (un appui les autorise).
public struct AccesBot: Codable, Sendable, Equatable {
    public struct Personne: Codable, Sendable, Equatable, Identifiable, Hashable {
        public var id: String
        public var nom: String
        public var le: String?
    }
    public var autorises: [Personne] = []
    public var demandes: [Personne] = []
    public init() {}
}
