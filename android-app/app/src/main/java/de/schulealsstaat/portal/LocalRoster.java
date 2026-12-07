package de.schulealsstaat.portal;

import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.spec.MGF1ParameterSpec;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;

final class LocalRoster {
    private static final String ALIAS = "sas-local-roster-v1";
    private static final byte[] HEADER = "SASROSTER1".getBytes(StandardCharsets.US_ASCII);
    private static final int WRAPPED_SIZE = 256;
    private static final int NONCE_SIZE = 12;
    private static final int MAX_BYTES = 512 * 1024;
    private static final int EXPECTED_COUNT = 991;
    private static final long TRANSFER_LIFETIME_MS = 24 * 60 * 60 * 1000L;
    private static final String SUFFIX = "@accounts.schule-als-staat.invalid";
    private static final Pattern LOGIN = Pattern.compile("SAS-[A-HJ-NP-Z2-9]{10}");

    private final AtomicFile file;

    LocalRoster(File directory) {
        file = new AtomicFile(new File(directory, "local-roster.sas"));
    }

    boolean exists() {
        return file.getBaseFile().isFile();
    }

    String enrollmentKey() throws Exception {
        KeyStore store = keyStore();
        if (!store.containsAlias(ALIAS)) {
            if (exists()) throw new IOException("Missing roster key");
            KeyGenParameterSpec.Builder spec = new KeyGenParameterSpec.Builder(
                    ALIAS, KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(2048)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setUserAuthenticationRequired(true);
            if (Build.VERSION.SDK_INT >= 30) {
                spec.setUserAuthenticationParameters(30, KeyProperties.AUTH_DEVICE_CREDENTIAL);
            } else {
                spec.setUserAuthenticationValidityDurationSeconds(30);
            }
            KeyPairGenerator generator = KeyPairGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore");
            generator.initialize(spec.build());
            generator.generateKeyPair();
        }
        return Base64.encodeToString(store.getCertificate(ALIAS).getPublicKey().getEncoded(),
                Base64.NO_WRAP);
    }

    List<Entry> open() throws Exception {
        try (InputStream input = file.openRead()) {
            return decrypt(readBounded(input), false);
        }
    }

    List<Entry> importTransfer(InputStream source) throws Exception {
        byte[] sealed = readBounded(source);
        List<Entry> entries = decrypt(sealed, true);
        FileOutputStream output = file.startWrite();
        try {
            output.write(sealed);
            file.finishWrite(output);
        } catch (IOException | RuntimeException error) {
            file.failWrite(output);
            throw error;
        }
        try (InputStream stored = file.openRead()) {
            if (!Arrays.equals(sealed, readBounded(stored))) {
                throw new IOException("Incomplete roster write");
            }
        }
        return entries;
    }

    private static KeyStore keyStore() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        return keyStore;
    }

    private static byte[] readBounded(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int length;
        while ((length = input.read(chunk)) != -1) {
            if (bytes.size() + length > MAX_BYTES) throw new IOException("Oversized roster");
            bytes.write(chunk, 0, length);
        }
        return bytes.toByteArray();
    }

    private static List<Entry> decrypt(byte[] sealed, boolean importing) throws Exception {
        ByteBuffer buffer = ByteBuffer.wrap(sealed);
        byte[] magic = new byte[HEADER.length];
        byte[] wrapped = new byte[WRAPPED_SIZE];
        byte[] nonce = new byte[NONCE_SIZE];
        buffer.get(magic).get(wrapped).get(nonce);
        if (!Arrays.equals(magic, HEADER)) throw new IOException("Unknown roster format");

        PrivateKey privateKey = (PrivateKey) keyStore().getKey(ALIAS, null);
        Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        rsa.init(Cipher.DECRYPT_MODE, privateKey, new OAEPParameterSpec(
                "SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT));
        byte[] aesKey = rsa.doFinal(wrapped);
        try {
            if (aesKey.length != 32) throw new IOException("Invalid roster key");
            Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
            aes.init(Cipher.DECRYPT_MODE, new SecretKeySpec(aesKey, "AES"),
                    new GCMParameterSpec(128, nonce));
            aes.updateAAD(HEADER);
            byte[] plain = aes.doFinal(sealed, buffer.position(), buffer.remaining());
            try {
                return parse(plain, importing);
            } finally {
                Arrays.fill(plain, (byte) 0);
            }
        } finally {
            Arrays.fill(aesKey, (byte) 0);
        }
    }

    private static List<Entry> parse(byte[] bytes, boolean importing) throws Exception {
        JSONObject roster = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        long now = System.currentTimeMillis();
        long issued = roster.getLong("issued_ms");
        if (importing && (issued > now || issued < now - TRANSFER_LIFETIME_MS)) {
            throw new ExpiredTransferException();
        }
        JSONArray rows = roster.getJSONArray("citizens");
        if (rows.length() != EXPECTED_COUNT) throw new IOException("Incomplete roster");
        List<Entry> entries = new ArrayList<>(EXPECTED_COUNT);
        Set<String> ids = new HashSet<>();
        Set<String> numbers = new HashSet<>();
        Set<String> cardCodes = new HashSet<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            String login = row.getString("login_id");
            if (!LOGIN.matcher(login).matches() || !ids.add(login)) {
                throw new IOException("Invalid or duplicate identifier");
            }
            String number = row.optString("local_number");
            String group = row.optString("class_label");
            String cardCode = row.optString("card_code").toLowerCase(Locale.ROOT);
            if ((!number.isEmpty() && (!number.matches("[0-9]{5}") || !numbers.add(number)))
                    || (!group.isEmpty() && !group.matches("[A-Z0-9 ]{1,16}"))
                    || (!cardCode.isEmpty() && (!cardCode.matches("[a-f0-9]{16}|[a-f0-9]{48}")
                            || !cardCodes.add(cardCode)))) {
                throw new IOException("Invalid local lookup fields");
            }
            entries.add(new Entry(readName(row, "first_name"), readName(row, "last_name"),
                    login, number, group, cardCode));
        }
        return entries;
    }

    private static String readName(JSONObject row, String key) throws Exception {
        Object field = row.get(key);
        if (!(field instanceof String)) throw new IOException("Invalid name");
        String name = ((String) field).trim();
        if (name.isEmpty() || name.length() > 120 || name.codePoints().anyMatch(
                point -> Character.isISOControl(point) || Character.getType(point) == Character.FORMAT)) {
            throw new IOException("Invalid name");
        }
        return name;
    }

    static String normalize(String value) {
        return Normalizer.normalize(value, Normalizer.Form.NFD)
                .replaceAll("\\p{M}+", "")
                .toLowerCase(Locale.ROOT).replace("ß", "ss");
    }

    static final class ExpiredTransferException extends IOException {}

    static final class Entry {
        final String firstName;
        final String lastName;
        final String login;
        final String account;
        final String number;
        final String group;
        private final String cardCode;
        private final String fullName;
        private final String reversedName;

        Entry(String firstName, String lastName, String login, String number, String group, String cardCode) {
            this.firstName = firstName;
            this.lastName = lastName;
            this.login = login;
            this.number = number;
            this.group = group;
            this.cardCode = cardCode;
            this.account = login.substring(4).toLowerCase(Locale.ROOT) + SUFFIX;
            this.fullName = normalize(firstName + " " + lastName);
            this.reversedName = normalize(lastName + " " + firstName);
        }

        boolean matches(String query) {
            return fullName.contains(query) || reversedName.contains(query)
                    || login.toLowerCase(Locale.ROOT).contains(query)
                    || account.contains(query) || number.startsWith(query);
        }

        boolean matchesQr(String value) {
            String code = value.trim().toLowerCase(Locale.ROOT);
            if (code.startsWith("sas-id:")) code = code.substring(7);
            return login.equalsIgnoreCase(code) || account.equals(code)
                    || (!number.isEmpty() && number.equals(code))
                    || (!cardCode.isEmpty() && cardCode.equals(code));
        }
    }
}
