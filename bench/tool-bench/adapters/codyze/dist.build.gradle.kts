// Assembles the released Maven Central artifacts (no source build) into lib/.
plugins { java }
repositories { mavenCentral() }
val cpgVersion = "11.0.6"
dependencies {
    implementation("de.fraunhofer.aisec:cpg-neo4j:$cpgVersion")
    implementation("de.fraunhofer.aisec:codyze:$cpgVersion")
    implementation("de.fraunhofer.aisec:cpg-language-typescript:$cpgVersion")
    implementation("de.fraunhofer.aisec:cpg-language-python:$cpgVersion")
}
tasks.register<Sync>("assembleLib") {
    from(configurations.runtimeClasspath)
    into(layout.projectDirectory.dir("lib"))
}
