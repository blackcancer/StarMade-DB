import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.util.Base64;

import javax.tools.ToolProvider;

/** Compile the optional JDBC row helper using the current JDK. */
public class CompileJdbcRows {
    public static void main(String[] args) {
        if (ToolProvider.getSystemJavaCompiler() == null) System.exit(2);
        System.exit(ToolProvider.getSystemJavaCompiler().run(null, null, null, args));
    }

    /** Disposable bridge benchmark. Excluded from the SDK and its runtime classpath. */
    public static final class JdbcProbe {
        private static final byte[] payload = new byte[65536];

        /** Exercise every possible signed byte value. */
        static {
            for (int i = 0; i < payload.length; ++i) payload[i] = (byte)i;
        }

        /** Return a detached payload for the direct bridge. */
        public static byte[] direct() {
            return payload.clone();
        }

        /** Return the same content in the SDK transfer encoding. */
        public static String encoded() {
            return Base64.getEncoder().encodeToString(payload);
        }

        /** Bind the fixed shape of the benchmark query in one call. */
        public static void bind(PreparedStatement statement, String key, String bytes, String text) throws SQLException {
            String[] values = {key, bytes, text};
            for (int i = 0; i < values.length; i++) {
                try {
                    statement.setString(i + 1, values[i]);
                } catch (SQLException error) {
                    throw new SQLException("Parameter " + (i + 1), error.getSQLState(), error);
                }
            }
        }
    }
}
