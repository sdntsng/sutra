import CryptoKit
import Foundation
import Security

struct OpenRouterConnection {
    let authorizationURL: URL
    private let verifier: String
    private let expires = Date().addingTimeInterval(600)

    init() throws {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = bytes.withUnsafeMutableBytes { buffer in
            SecRandomCopyBytes(kSecRandomDefault, buffer.count, buffer.baseAddress!)
        }
        guard status == errSecSuccess else { throw ConnectionError.keychain(status) }
        verifier = Self.base64URL(Data(bytes))
        let challenge = Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
        // The documented no-callback flow avoids a listening socket and works
        // even when opening the authorization page dismisses our menu popover.
        var components = URLComponents()
        components.scheme = "https"
        components.host = "openrouter.ai"
        components.path = "/auth"
        components.queryItems = [
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "key_label", value: "Sutra"),
        ]
        guard let url = components.url else { throw LLMAnalysisError.invalidEndpoint }
        authorizationURL = url
    }

    func exchange(_ code: String) async throws -> String {
        guard Date() < expires else { throw ConnectionError.expired }
        struct Response: Decodable { let key: String }
        var request = URLRequest(url: .init(string: "https://openrouter.ai/api/v1/auth/keys")!, timeoutInterval: 30)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "code": code.trimmingCharacters(in: .whitespacesAndNewlines),
            "code_verifier": verifier,
            "code_challenge_method": "S256",
        ])
        let response = try JSONDecoder().decode(Response.self, from: try await ProviderHTTP.send(request))
        guard !response.key.isEmpty else { throw LLMAnalysisError.invalidResponse }
        return response.key
    }

    private static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    enum ConnectionError: LocalizedError {
        case expired
        case keychain(OSStatus)

        var errorDescription: String? {
            switch self {
            case .expired: return "Sign-in expired. Start again to get a new code."
            case .keychain(let status): return "Could not access the OpenRouter credential (code \(status))"
            }
        }
    }

    private static var keychainItem: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "ai.sutra.app.openrouter",
         kSecAttrAccount as String: Paths.supportDir.standardizedFileURL.path]
    }

    static func savedKey() throws -> String? {
        var query = keychainItem
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw ConnectionError.keychain(status) }
        guard let data = item as? Data, let key = String(data: data, encoding: .utf8) else {
            throw LLMAnalysisError.invalidResponse
        }
        return key
    }

    static func saveKey(_ key: String) throws {
        let data = [kSecValueData as String: Data(key.utf8)]
        var status = SecItemUpdate(keychainItem as CFDictionary, data as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(keychainItem.merging(data) { _, value in value } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw ConnectionError.keychain(status) }
    }

    static func disconnect() throws {
        let status = SecItemDelete(keychainItem as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ConnectionError.keychain(status) }
    }
}
