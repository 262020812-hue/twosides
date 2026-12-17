export default function PrivacyPage() {
  return (
    <div className="max-w-4xl mx-auto px-4 py-16">
      <h1 className="text-3xl font-bold text-gray-900 mb-8">Privacy Policy</h1>
      <div className="prose max-w-none">
        <section>
          <h2 className="text-xl font-semibold mb-3">Last updated: December 2026</h2>
          
          <p className="mb-4">
            TwoSides respects your privacy. This policy outlines how we handle personal information in our Bangladesh-focused random chat platform.
          </p>

          <h3 className="text-lg font-semibold mb-2 mt-6">Information We Collect</h3>
          <ul className="list-disc pl-6 mb-4">
            <li><strong>Anonymous accounts:</strong> We store gender selection, session data, and technical information (IP address for moderation). No names, phone numbers, or unnecessary personal data.</li>
            <li><strong>Chat messages:</strong> Message content and metadata for moderation purposes only. Retained for security and abuse prevention.</li>
            <li><strong>Usage data:</strong> Connection timestamps, report history, and safety violations.</li>
          </ul>

          <h3 className="text-lg font-semibold mb-2 mt-6">How We Use Information</h3>
          <ul className="list-disc pl-6 mb-4">
            <li>Match users for conversations</li>
            <li>Prevent abuse, harassment, and illegal content</li>
            <li>Enforce community guidelines and terms of service</li>
            <li>Improve platform safety and functionality</li>
          </ul>

          <h3 className="text-lg font-semibold mb-2 mt-6">Data Retention</h3>
          <p className="mb-4">
            Chat messages are retained only as long as needed for moderation and security. Report evidence is stored securely with restricted admin access and audit trails. Unnecessary personal information is deleted promptly.
          </p>

          <h3 className="text-lg font-semibold mb-2 mt-6">Your Rights</h3>
          <p className="mb-4">
            You may request deletion of your anonymous account data. Note that moderation records may be retained for safety purposes in accordance with applicable law.
          </p>

          <h3 className="text-lg font-semibold mb-2 mt-6">Age Requirement</h3>
          <p className="mb-4">
            TwoSides is intended for adults aged 18 and above. We do not knowingly collect data from minors. If we discover underage use, accounts will be removed.
          </p>

          <p className="text-sm text-gray-600 mt-8">
            For privacy requests, contact: privacy@twosides.example
          </p>
        </section>
      </div>
    </div>
  );
}
