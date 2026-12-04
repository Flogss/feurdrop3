import Foundation

/// Tous les points d'acces du serveur, types. Les vues et les modeles d'ecran
/// appellent ces fonctions ; aucun chemin d'URL n'existe ailleurs.
public struct DropAPI: Sendable {
    public let client: APIClient

    public init(client: APIClient) {
        self.client = client
    }

    public init(baseURL: URL) {
        self.init(client: APIClient(baseURL: baseURL))
    }

    // MARK: - Connexion

    /// Le mot de passe du dashboard contre un jeton de session (72 h au plus,
    /// a garder dans le trousseau). Erreurs : `.nonConnecte("Mot de passe
    /// incorrect")`, `.server(429, "Trop d'essais...")`.
    public func connexion(motDePasse: String, appareil: String) async throws -> SessionApp {
        struct Corps: Encodable, Sendable {
            let motDePasse: String
            let mode: String
            let appareil: String
        }
        return try await client.send(.post, "/api/auth/connexion", body: Corps(motDePasse: motDePasse, mode: "app", appareil: appareil), timeout: 30)
    }

    /// Ferme cette session cote serveur (le jeton ne vaudra plus rien).
    public func deconnexion() async throws {
        _ = try await client.raw(.post, "/api/auth/deconnexion")
    }

    /// Ferme toutes les sessions, sur tous les appareils (celle-ci comprise).
    @discardableResult
    public func deconnexionPartout() async throws -> Int {
        struct Reponse: Decodable, Sendable { let fermees: Int }
        let r: Reponse = try await client.send(.post, "/api/auth/deconnexion-partout")
        return r.fermees
    }

    /// Cette session : jusqu'a quand, et combien d'appareils sont connectes.
    public func session() async throws -> InfoSession {
        try await client.send(.get, "/api/auth/session")
    }

    // MARK: - Dashboard

    public func stats() async throws -> Stats {
        try await client.send(.get, "/api/stats")
    }

    public func stock() async throws -> Stock {
        try await client.send(.get, "/api/stock")
    }

    public func adjustStock(_ delta: Int, kind: StockKind) async throws -> Stock {
        struct Corps: Encodable, Sendable { let delta: Int; let kind: String }
        return try await client.send(.post, "/api/stock/adjust", body: Corps(delta: delta, kind: kind.rawValue), operation: true)
    }

    /// Le "+N" des notifications compte depuis la derniere fois qu'on a regarde.
    public func markSeen() async throws {
        _ = try await client.raw(.post, "/api/push/seen")
    }

    /// Les colis arrives depuis `since` ("2026-10-03 10:20:00", heure du serveur).
    public func newParcels(since: String) async throws -> NewParcels {
        try await client.send(.get, "/api/colis/nouveaux", query: [URLQueryItem(name: "depuis", value: since)])
    }

    // MARK: - Tournee

    /// Ce qu'on peut emporter (pour choisir les transporteurs avant de partir).
    public func tourChoix() async throws -> TourChoix {
        try await client.send(.get, "/api/tour/choix")
    }

    /// Depart en tournee avec les transporteurs choisis (`selection` : leurs
    /// cles, nil : tout).
    public func startTour(selection: [String]? = nil) async throws -> TourDepart {
        struct Corps: Encodable, Sendable { let selection: [String]? }
        return try await client.send(.post, "/api/tour/start", body: Corps(selection: selection))
    }

    /// L'heure de depart de la tournee que l'ecran affiche : le serveur refuse
    /// (409) de terminer ou d'annuler une tournee deja finie, ou une autre
    /// commencee depuis, au lieu de dropper des colis qui n'etaient pas du sac.
    private struct TourAffichee: Encodable, Sendable { let startedAt: String? }

    /// retour de tournee : ce qu'on avait emporte (et imprime) est drope
    public func finishTour(startedAt: String? = nil) async throws -> DropResult {
        try await client.send(.post, "/api/tour/finish", body: TourAffichee(startedAt: startedAt))
    }

    /// annulation : on referme sans rien dropper
    public func cancelTour(startedAt: String? = nil) async throws {
        _ = try await client.raw(.post, "/api/tour/end", body: TourAffichee(startedAt: startedAt))
    }

    public func dismissTourSummary() async throws {
        _ = try await client.raw(.post, "/api/tour/dismiss-summary")
    }

    // MARK: - Drops

    public func dropAll() async throws -> DropResult {
        try await client.send(.post, "/api/colis/drop-all")
    }

    /// les LIT partent sur une autre imprimante, souvent un autre jour
    public func dropAllExceptLit() async throws -> DropResult {
        try await client.send(.post, "/api/colis/drop-all-except-lit")
    }

    public func dropSender(_ name: String) async throws -> DropResult {
        try await client.send(.post, "/api/colis/drop-sender/\(segment(name))")
    }

    /// un transporteur : ses etiquettes classiques, jamais ses speciaux
    public func dropCarrier(_ code: String) async throws -> DropResult {
        try await client.send(.post, "/api/colis/drop-carrier/\(segment(code))")
    }

    /// les speciaux des seuls transporteurs choisis
    public func dropSpecials(_ carriers: [String]) async throws -> DropResult {
        struct Corps: Encodable, Sendable { let carriers: [String] }
        return try await client.send(.post, "/api/colis/drop-specials", body: Corps(carriers: carriers))
    }

    /// annule un drop : le colis repasse en attente
    public func undrop(_ id: Int) async throws {
        _ = try await client.raw(.post, "/api/colis/\(id)/undrop")
    }

    // MARK: - Historique

    public func journal(avant: Int? = nil, filtre: FiltreJournal = .tout, limite: Int = 30) async throws -> PageJournal {
        var query = [URLQueryItem(name: "limite", value: String(limite))]
        if let avant { query.append(URLQueryItem(name: "avant", value: String(avant))) }
        if filtre != .tout { query.append(URLQueryItem(name: "filtre", value: filtre.rawValue)) }
        return try await client.send(.get, "/api/journal", query: query)
    }

    /// +n colis a la main (plusieurs appuis en une operation)
    public func quickAdd(sender: String, n: Int = 1) async throws {
        struct Corps: Encodable, Sendable { let n: Int }
        _ = try await client.raw(.post, "/api/colis/quick-add/\(segment(sender))", body: Corps(n: n), operation: true)
    }

    /// -n colis a la main ; renvoie combien ont ete retires
    @discardableResult
    public func quickRemove(sender: String, n: Int = 1) async throws -> Int {
        struct Corps: Encodable, Sendable { let n: Int }
        struct Reponse: Decodable, Sendable { let removed: Int? }
        let r: Reponse = try await client.send(.post, "/api/colis/quick-remove/\(segment(sender))", body: Corps(n: n), operation: true)
        return r.removed ?? n
    }

    // MARK: - Impression

    public func setAutoPrint(_ enabled: Bool) async throws {
        struct Corps: Encodable, Sendable { let enabled: Bool }
        _ = try await client.raw(.post, "/api/print/auto", body: Corps(enabled: enabled))
    }

    public func impressionAuto() async throws -> ImpressionAuto {
        try await client.send(.get, "/api/print/auto")
    }

    /// Les filtres sont gardes par le serveur ; l'agent du Mac les applique a
    /// son prochain sondage.
    public func regleImpressionAuto(filtres: ImpressionAuto.Filtres) async throws -> ImpressionAuto {
        struct Corps: Encodable, Sendable { let filtres: ImpressionAuto.Filtres }
        return try await client.send(.post, "/api/print/auto", body: Corps(filtres: filtres), operation: true)
    }

    public func printSummary(scope: PrintScope) async throws -> PrintSummary {
        try await client.send(.get, "/api/print/resume", query: [URLQueryItem(name: "scope", value: scope.rawValue)])
    }

    public func parcels(category: String, scope: PrintScope) async throws -> [Parcel] {
        let page: PrintParcels = try await client.send(
            .get, "/api/print/colis",
            query: [URLQueryItem(name: "categorie", value: category), URLQueryItem(name: "scope", value: scope.rawValue)]
        )
        return page.colis
    }

    /// Construit le PDF des etiquettes : elles sont marquees imprimees au passage.
    public func buildLabels(_ request: PrintRequest) async throws -> PrintJob {
        try await client.send(.post, "/api/print/build", body: request, timeout: 120)
    }

    /// Le PDF construit, a imprimer (AirPrint) ou partager. `marquer=0` : le
    /// telechargement ne marque rien, l'app confirme apres l'impression.
    public func labelsPDF(_ job: PrintJob) async throws -> Data {
        try await client.raw(.get, job.url, query: [URLQueryItem(name: "marquer", value: "0")], timeout: 60)
    }

    /// La fenetre d'impression a confirme : les etiquettes du PDF sont
    /// marquees imprimees (une seule fois par PDF).
    public func confirmPrinted(_ job: PrintJob, par: String) async throws {
        struct Corps: Encodable, Sendable { let ids: [Int]; let par: String }
        _ = try await client.raw(.post, "/api/print/job/\(job.jobId)/imprime", body: Corps(ids: job.ids ?? [], par: par))
    }

    public func editParcel(_ id: Int, _ patch: ParcelPatch) async throws -> ParcelPatchResult {
        try await client.send(.patch, "/api/print/colis/\(id)", body: patch)
    }

    /// Une operation identifiee (Idempotency-Key) : renvoyee apres une coupure,
    /// elle n'est appliquee qu'une fois ; un colis deja drope repond « deja fait ».
    public func dropParcel(_ id: Int) async throws {
        _ = try await client.raw(.post, "/api/print/colis/\(id)/drop", timeout: 12, operation: true)
    }

    /// retire le colis et efface son fichier sur Telegram
    public func deleteParcel(_ id: Int) async throws {
        _ = try await client.raw(.delete, "/api/print/colis/\(id)")
    }

    // MARK: - Controle des depots

    /// La page : compteurs, etat de la file, lignes. Ne fait que lire la base
    /// du serveur (aucun transporteur n'est interroge).
    public func depots() async throws -> DepotsVue {
        try await client.send(.get, "/api/depots", timeout: 30)
    }

    /// les compteurs seuls, pour la pastille du dashboard
    public func depotsResume() async throws -> DepotsResume {
        try await client.send(.get, "/api/depots/resume")
    }

    public func depot(_ colisID: Int) async throws -> DepotDetail {
        try await client.send(.get, "/api/depots/\(colisID)")
    }

    /// « Vérifier » : une lecture tout de suite (refusee poliment si le
    /// transporteur a demande une pause, ou s'il se verifie a la main)
    public func verifieDepot(_ colisID: Int) async throws -> DepotDetail {
        try await client.send(.post, "/api/depots/\(colisID)/verifier", timeout: 45)
    }

    /// ce qu'on a vu sur la page officielle (UPS, DHL...)
    public func constateDepot(_ colisID: Int, _ choix: DepotConstatChoix) async throws -> DepotDetail {
        struct Corps: Encodable, Sendable { let resultat: String }
        return try await client.send(.post, "/api/depots/\(colisID)/constat", body: Corps(resultat: choix.rawValue))
    }

    /// « Redrop » : le colis a ete oublie ; il revient « à poster » a 0 €, son
    /// suivi et son historique restent. Rejoue, le serveur rend le meme.
    public func redropDepot(_ colisID: Int) async throws -> DepotRedropReponse {
        try await client.send(.post, "/api/depots/\(colisID)/redrop")
    }

    /// « Relancer les vérifications en attente » : un passage en fond, au
    /// rythme de La Poste ; la reponse part tout de suite.
    public func relanceDepots() async throws {
        _ = try await client.raw(.post, "/api/depots/relancer")
    }

    // MARK: « Tout vérifier »

    /// Lance (ou complete) la campagne : l'API La Poste part aussitot, les
    /// pages officielles attendent l'app du Mac.
    public func lanceCampagne(force: Bool = false) async throws -> DepotCampagneEtat {
        struct Corps: Encodable { let force: Bool }
        return try await client.send(.post, "/api/depots/campagne", body: Corps(force: force))
    }

    public func campagne() async throws -> DepotCampagneEtat {
        try await client.send(.get, "/api/depots/campagne")
    }

    public func annuleCampagne() async throws -> DepotCampagneEtat {
        try await client.send(.post, "/api/depots/campagne/annuler")
    }

    /// L'app du Mac se signale (toutes les 10 s) : y a-t-il des pages a lire ?
    public func signaleAgent(nom: String) async throws -> DepotAgentSignal {
        try await client.send(.get, "/api/depots/agent", query: [URLQueryItem(name: "nom", value: nom)])
    }

    /// L'app du Mac : un lot de pages a lire (un seul transporteur), avec un bail.
    public func travailCampagne(agent: String, lot: Int = 6) async throws -> DepotTravail {
        try await client.send(.get, "/api/depots/campagne/travail", query: [URLQueryItem(name: "agent", value: agent), URLQueryItem(name: "lot", value: String(lot))])
    }

    /// L'app du Mac : ce qu'elle a vu sur chaque page.
    public func envoieResultats(agent: String, _ resultats: [DepotPageLue]) async throws -> DepotResultatsReponse {
        struct Corps: Encodable { let agent: String; let resultats: [DepotPageLue] }
        return try await client.send(.post, "/api/depots/campagne/resultats", body: Corps(agent: agent, resultats: resultats), timeout: 30)
    }

    /// Couper ou rallumer la lecture automatique d'un transporteur.
    public func lectureDepots(_ code: String, active: Bool) async throws -> DepotsEtat {
        struct Corps: Encodable { let active: Bool }
        return try await client.send(.post, "/api/depots/lecture/\(code)", body: Corps(active: active))
    }

    // MARK: - Statistiques

    public func revenue() async throws -> RevenueSummary {
        try await client.send(.get, "/api/stats/revenue")
    }

    public func dailySeries() async throws -> [DayRevenue] {
        let serie: DailySeries = try await client.send(.get, "/api/stats/revenue/daily-series")
        return serie.days
    }

    public func weeklySeries() async throws -> [WeekRevenue] {
        let serie: WeeklySeries = try await client.send(.get, "/api/stats/revenue/weekly-series")
        return serie.weeks
    }

    public func monthlySeries() async throws -> [MonthRevenue] {
        let serie: MonthlySeries = try await client.send(.get, "/api/stats/revenue/monthly-series")
        return serie.months
    }

    // MARK: - Itineraire boites jaunes

    /// La tournee la plus rapide en voiture (le calcul peut prendre quelques
    /// secondes : matrice et trajet OSRM).
    public func calculeItineraire(_ demande: ItineraireDemande) async throws -> Itineraire {
        try await client.send(.post, "/api/itineraire/calcul", body: demande, timeout: 60)
    }

    /// Adresses proposees pour le depart ; `pres` : les plus proches d'abord.
    public func itineraireAdresses(_ texte: String, pres: (lat: Double, lon: Double)? = nil) async throws -> [ItineraireLieu] {
        var query = [URLQueryItem(name: "q", value: texte)]
        if let pres {
            query.append(URLQueryItem(name: "lat", value: String(pres.lat)))
            query.append(URLQueryItem(name: "lon", value: String(pres.lon)))
        }
        let r: ItineraireLieux = try await client.send(.get, "/api/itineraire/adresses", query: query)
        return r.lieux
    }

    /// L'adresse la plus proche d'une position (nil : rien a moins de 300 m).
    public func itineraireLieu(lat: Double, lon: Double) async throws -> ItineraireLieu? {
        let r: ItineraireLieuReponse = try await client.send(.get, "/api/itineraire/lieu", query: [
            URLQueryItem(name: "lat", value: String(lat)), URLQueryItem(name: "lon", value: String(lon)),
        ])
        return r.lieu
    }

    // MARK: - Bordereaux

    /// Les etiquettes : filtrees (etape, texte, transporteur, a partir d'un jour
    /// « AAAA-MM-JJ », categorie : id ou "aucune") et triees ("recent",
    /// "ancien", "transporteur") ; `decalage` : la page suivante.
    public func bordereaux(
        filtre: String = "tous", texte: String = "", transporteur: String? = nil, depuis: String? = nil,
        categorie: String? = nil, tri: String = "recent", decalage: Int? = nil
    ) async throws -> BordereauxListe {
        var query = [URLQueryItem(name: "filtre", value: filtre), URLQueryItem(name: "tri", value: tri)]
        if !texte.isEmpty { query.append(URLQueryItem(name: "q", value: texte)) }
        if let transporteur, !transporteur.isEmpty { query.append(URLQueryItem(name: "transporteur", value: transporteur)) }
        if let depuis, !depuis.isEmpty { query.append(URLQueryItem(name: "depuis", value: depuis)) }
        if let categorie, !categorie.isEmpty { query.append(URLQueryItem(name: "categorie", value: categorie)) }
        if let decalage { query.append(URLQueryItem(name: "decalage", value: String(decalage))) }
        return try await client.send(.get, "/api/bordereaux", query: query)
    }

    public func categoriesBordereaux() async throws -> [BordereauCategorie] {
        let r: BordereauxCategories = try await client.send(.get, "/api/bordereaux/categories")
        return r.categories
    }

    private struct CorpsCategorie: Encodable, Sendable { let nom: String }
    private struct ReponseCategorie: Decodable, Sendable { let categorie: BordereauCategorie? }

    public func creeCategorieBordereaux(_ nom: String) async throws -> BordereauCategorie? {
        let r: ReponseCategorie = try await client.send(.post, "/api/bordereaux/categories", body: CorpsCategorie(nom: nom))
        return r.categorie
    }

    /// `{"categorie": null}` pour declasser : la cle est ecrite meme a nil
    /// (l'encodage par defaut l'omettrait)
    private struct CorpsCategorieModif: Encodable, Sendable {
        let nom: String?
        let couleur: String?
    }

    public func modifieCategorieBordereaux(_ id: Int, nom: String? = nil, couleur: String? = nil) async throws -> BordereauCategorie? {
        let r: ReponseCategorie = try await client.send(.patch, "/api/bordereaux/categories/\(id)", body: CorpsCategorieModif(nom: nom, couleur: couleur))
        return r.categorie
    }

    private struct ReponseOk: Decodable, Sendable { let ok: Bool? }

    /// Supprime une categorie : ses etiquettes restent, sans categorie.
    public func supprimeCategorieBordereaux(_ id: Int) async throws {
        let _: ReponseOk = try await client.send(.delete, "/api/bordereaux/categories/\(id)")
    }

    // MARK: - Pages du site dans l'app

    private struct CorpsPont: Encodable, Sendable { let chemin: String }
    private struct ReponsePont: Decodable, Sendable { let url: String }

    /// Un code a usage unique (60 s) pour ouvrir une page de bordereaux du site
    /// dans une fenetre de l'app, sans redemander le mot de passe.
    public func pont(vers chemin: String) async throws -> String {
        let r: ReponsePont = try await client.send(.post, "/api/auth/pont", body: CorpsPont(chemin: chemin))
        return r.url
    }

    private struct CorpsClasse: Encodable, Sendable {
        let categorie: Int?
        enum Cle: String, CodingKey { case categorie }
        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: Cle.self)
            try c.encode(categorie, forKey: .categorie)
        }
    }

    /// Classe une etiquette (nil : sans categorie). Rien n'est ecrit dans l'etiquette.
    public func classeBordereau(_ id: Int, categorie: Int?) async throws -> BordereauCategorie? {
        let r: ReponseCategorie = try await client.send(.put, "/api/bordereaux/\(id)/categorie", body: CorpsClasse(categorie: categorie))
        return r.categorie
    }

    public func bordereauxEtat() async throws -> BordereauxEtat {
        try await client.send(.get, "/api/bordereaux/etat")
    }

    /// Un numero (entier, debut, fin, morceau, a une faute pres) dans les codes
    /// lus et les numeros des colis.
    public func rechercheBordereaux(_ texte: String) async throws -> BordereauxRecherche {
        try await client.send(.get, "/api/bordereaux/recherche", query: [URLQueryItem(name: "q", value: texte)])
    }

    /// Une etiquette (sans la relire).
    public func bordereau(_ id: Int) async throws -> BordereauDetail {
        try await client.send(.get, "/api/bordereaux/\(id)")
    }

    private struct CorpsAnalyse: Encodable, Sendable { let force: Bool }

    /// Lire les codes maintenant (`force` : relire une etiquette deja lue).
    public func analyseBordereau(_ id: Int, force: Bool = false) async throws -> BordereauDetail {
        try await client.send(.post, "/api/bordereaux/\(id)/analyse", body: CorpsAnalyse(force: force), timeout: 120)
    }

    /// Le fichier d'origine, tel quel (PDF ou image).
    public func fichierBordereau(_ id: Int) async throws -> Data {
        try await client.raw(.get, "/api/bordereaux/\(id)/fichier", timeout: 60)
    }

    private struct CorpsAnnotation: Encodable, Sendable { let texte: String }
    private struct ReponseAnnotation: Decodable, Sendable { let annotation: BordereauAnnotation? }

    /// La note d'etude (vide : effacee). Jamais ecrite dans le fichier.
    public func annoteBordereau(_ id: Int, texte: String) async throws -> BordereauAnnotation? {
        let r: ReponseAnnotation = try await client.send(.put, "/api/bordereaux/\(id)/annotation", body: CorpsAnnotation(texte: texte))
        return r.annotation
    }

    // MARK: - Heures de drop

    private struct CorpsHeureDrop: Encodable, Sendable {
        let heure: String
        let transporteurs: [String]
    }

    public func heuresDrop() async throws -> HeuresDrop {
        try await client.send(.get, "/api/heures-drop")
    }

    /// « 16:00 » et les transporteurs postes a cette heure
    public func ajouteHeureDrop(heure: String, transporteurs: [String]) async throws -> HeuresDrop {
        try await client.send(.post, "/api/heures-drop", body: CorpsHeureDrop(heure: heure, transporteurs: transporteurs))
    }

    public func modifieHeureDrop(id: String, heure: String, transporteurs: [String]) async throws -> HeuresDrop {
        try await client.send(.patch, "/api/heures-drop/\(segment(id))", body: CorpsHeureDrop(heure: heure, transporteurs: transporteurs))
    }

    public func retireHeureDrop(id: String) async throws -> HeuresDrop {
        try await client.send(.delete, "/api/heures-drop/\(segment(id))")
    }

    // MARK: - Espaces expediteurs

    /// Cree le lien prive d'un expediteur, ou le regenere (l'ancien cesse de
    /// marcher).
    public func creePortail(senderID: Int) async throws -> Sender {
        try await client.send(.post, "/api/senders/\(senderID)/portail")
    }

    public func retirePortail(senderID: Int) async throws -> Sender {
        try await client.send(.delete, "/api/senders/\(senderID)/portail")
    }

    // MARK: - Expediteurs et dettes

    public func senders() async throws -> [Sender] {
        try await client.send(.get, "/api/senders")
    }

    public func accesBot() async throws -> AccesBot {
        try await client.send(.get, "/api/acces-bot")
    }

    public func autoriseBot(id: String, nom: String? = nil) async throws -> AccesBot {
        struct Corps: Encodable, Sendable { let id: String; let nom: String? }
        return try await client.send(.post, "/api/acces-bot", body: Corps(id: id, nom: nom))
    }

    public func retireBot(id: String) async throws -> AccesBot {
        try await client.send(.delete, "/api/acces-bot/\(id)")
    }

    public func addSender(name: String, price: Double, litPrice: Double, bjPrice: Double) async throws -> Sender {
        struct Corps: Encodable, Sendable { let name: String; let price: Double; let litPrice: Double; let bjPrice: Double }
        return try await client.send(.post, "/api/senders", body: Corps(name: name, price: price, litPrice: litPrice, bjPrice: bjPrice))
    }

    public func updatePrice(senderID: Int, field: PriceField, value: Double) async throws -> Sender {
        try await client.send(.put, "/api/senders/\(senderID)", body: [field.rawValue: value])
    }

    public func deleteSender(_ id: Int) async throws {
        _ = try await client.raw(.delete, "/api/senders/\(id)")
    }

    public func debts() async throws -> [Debt] {
        try await client.send(.get, "/api/debts")
    }

    /// `owed` : le montant affiche (et confirme). Si un autre colis a ete drope
    /// entre-temps, le serveur refuse (409) au lieu de marquer plus que prevu.
    public func markPaid(sender: String, owed: Double? = nil) async throws -> PayResult {
        struct Corps: Encodable, Sendable { let owed: Double? }
        return try await client.send(.post, "/api/debts/\(segment(sender))/pay", body: Corps(owed: owed))
    }

    public func mergeCandidates() async throws -> [MergeCandidate] {
        try await client.send(.get, "/api/senders/merge-candidates")
    }

    public func mergeIntoOther(_ ids: [Int]) async throws {
        struct Corps: Encodable, Sendable { let senderIds: [Int] }
        _ = try await client.raw(.post, "/api/senders/merge-to-other", body: Corps(senderIds: ids))
    }

    /// la meme personne qui a recree un compte : tout passe sur `target`
    public func merge(source: Int, into target: Int) async throws -> MergeResult {
        struct Corps: Encodable, Sendable { let sourceId: Int; let targetId: Int }
        return try await client.send(.post, "/api/senders/merge", body: Corps(sourceId: source, targetId: target))
    }

    // MARK: - Mode locker

    public func lockerPairs() async throws -> [LockerPair] {
        let reponse: LockerPairs = try await client.send(.get, "/api/special/paires")
        return reponse.paires
    }

    public func lockerCodeImage(pairID: Int) async throws -> Data {
        try await client.raw(.get, "/api/special/code/\(pairID)", timeout: 30)
    }

    /// "Fait" sur un code seul : la paire s'en va une fois le locker ouvert
    public func completeAlonePair(_ id: Int) async throws {
        _ = try await client.raw(.post, "/api/special/paires/\(id)/fini", timeout: 12, operation: true)
    }

    // MARK: - Suivi des colis

    public func trackingOverview() async throws -> TrackingOverview {
        try await client.send(.get, "/api/suivi/overview")
    }

    public func trackingRows(label: String?, offset: Int = 0, limit: Int = 200) async throws -> TrackingRows {
        try await client.send(.get, "/api/suivi/label", query: [
            URLQueryItem(name: "label", value: label ?? ""),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "offset", value: String(offset)),
        ])
    }

    public func liveCheck(since: Int) async throws -> LiveCheck {
        try await client.send(.get, "/api/suivi/live", query: [URLQueryItem(name: "since", value: String(since))], timeout: 8)
    }

    public func verify(text: String, name: String) async throws -> VerifyResult {
        struct Corps: Encodable, Sendable { let text: String; let name: String }
        return try await client.send(.post, "/api/suivi/verifier", body: Corps(text: text, name: name), timeout: 60)
    }

    public func recheck(_ milestone: Milestone) async throws {
        struct Corps: Encodable, Sendable { let milestones: [String] }
        _ = try await client.raw(.post, "/api/suivi/recheck", body: Corps(milestones: [milestone.rawValue]), timeout: 60)
    }

    public func cancelCheck() async throws {
        _ = try await client.raw(.post, "/api/suivi/annuler")
    }
}
