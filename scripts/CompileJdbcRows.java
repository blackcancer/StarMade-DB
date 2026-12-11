import javax.tools.ToolProvider;

/** Compile the optional JDBC row helper using the current JDK. */
class CompileJdbcRows {
    public static void main(String[] args) {
        if (ToolProvider.getSystemJavaCompiler() == null) System.exit(2);
        System.exit(ToolProvider.getSystemJavaCompiler().run(null, null, null, args));
    }
}
