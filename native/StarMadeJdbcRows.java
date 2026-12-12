import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Base64;

/** Copies bounded blocks from a JDBC cursor without crossing JNI for each cell. */
public final class StarMadeJdbcRows {
    private static final int MAX_BYTES = 16 * 1024 * 1024;

    private StarMadeJdbcRows() {}

    /** Bind flattened nullable strings using the same prepared batch. */
    public static void addRows(java.sql.PreparedStatement ps, int width, String[] values) throws java.sql.SQLException {
        for (int i = 0; i < values.length; i++) {
            ps.setString(i % width + 1, values[i]);
            if ((i + 1) % width == 0) ps.addBatch();
        }
    }

    /** Locate the driver selected by the running JVM, including an earlier classpath entry. */
    public static String driverPath() throws Exception {
        return new java.io.File(Class.forName("org.hsqldb.jdbc.JDBCDriver")
                .getProtectionDomain().getCodeSource().getLocation().toURI()).getCanonicalPath();
    }

    /** Use the public JDBC getters corresponding to the existing nodejs-jdbc projection. */
    public static String read(ResultSet rows, String types, int limit) throws SQLException, IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            out.writeBytes("SMR1");
            out.writeBytes(types);
            int count = 0;
            // Stop only between complete rows. Readers continue until an empty frame.
            while (count < limit && bytes.size() < 1024 * 1024 && rows.next()) {
                count++;
                for (int i = 0; i < types.length(); i++) {
                    int column = i + 1;
                    switch (types.charAt(i)) {
                        case 'i':
                            int value = rows.getInt(column);
                            boolean present = !rows.wasNull();
                            out.writeBoolean(present);
                            if (present) out.writeInt(value);
                            break;
                        case 'H': case 'B': case 'F': case 'R':
                            Object number = rows.getObject(column);
                            out.writeBoolean(number != null);
                            if (number != null) {
                                switch (types.charAt(i)) {
                                    case 'H': out.writeShort(((Number) number).shortValue()); break;
                                    case 'B': out.writeBoolean((Boolean) number); break;
                                    case 'F': out.writeFloat(((Number) number).floatValue()); break;
                                    default: out.writeDouble(((Number) number).doubleValue());
                                }
                            }
                            break;
                        case 'h': out.writeShort(rows.getShort(column)); break;
                        case 'b': out.writeBoolean(rows.getBoolean(column)); break;
                        case 'f': out.writeFloat(rows.getFloat(column)); break;
                        case 'd': out.writeDouble(rows.getDouble(column)); break;
                        case 'x':
                            byte[] binary = rows.getBytes(column);
                            out.writeInt(binary == null ? -1 : binary.length);
                            if (binary != null) {
                                requireCapacity(bytes.size(), binary.length);
                                out.write(binary);
                            }
                            break;
                        default:
                            Object text;
                            switch (types.charAt(i)) {
                                case 'D': text = rows.getDate(column); break;
                                case 'T': text = rows.getTime(column); break;
                                case 'S': text = rows.getTimestamp(column); break;
                                default: text = rows.getString(column); break;
                            }
                            if (text == null) out.writeInt(-1);
                            else {
                                String string = text.toString();
                                out.writeInt(string.length());
                                requireCapacity(bytes.size(), 2L * string.length());
                                out.writeChars(string);
                            }
                    }
                    requireCapacity(bytes.size(), 0);
                }
            }
            requireCapacity(bytes.size(), 4);
            out.writeInt(count);
        }
        return Base64.getEncoder().encodeToString(bytes.toByteArray());
    }

    /** Reject oversized frames before allocating their transfer representation. */
    private static void requireCapacity(int used, long additional) throws SQLException {
        if (additional > MAX_BYTES - used) throw new SQLException("JDBC row block exceeds 16 MiB", "22001");
    }
}
